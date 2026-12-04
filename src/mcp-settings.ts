/**
 * Shared local MCP settings & safe AI-client connector (Node side).
 *
 * Mirrors the Tauri shell (`src-tauri/src/main.rs`) and Rust MCP server
 * (`engine-rs/src/mcp.rs`) on the exact same config file:
 *   <config_dir>/compo/mcp-settings.json
 *
 * Environment overrides (`COMPO_CONFIG_DIR`, `COMPO_HOME_DIR`) keep tests
 * strictly isolated from the user's real config and home folders.
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

export interface McpSettings {
  /** Whether external AI apps may call compo MCP tools. Defaults to true when unconfigured. */
  enabled: boolean;
  /** Custom Agent workspace folder; empty means use `defaultAgentDir()`. */
  agentDir: string;
}

export interface AgentFoldersInfo {
  enabled: boolean;
  agentDir: string;
  isDefault: boolean;
  writable: boolean;
  configPath: string;
}

export type McpClientId = 'codex' | 'claudeDesktop' | 'cursor';

export interface McpClientStatus {
  detected: boolean;
  connected: boolean;
  configPath: string;
}

export interface McpHostInfo {
  enabled: boolean;
  agentDir: string;
  defaultAgentDir: string;
  configPath: string;
  binaryPath: string;
  isNative: boolean;
  clients: Record<McpClientId, McpClientStatus>;
}

export interface McpConnectResult {
  ok: boolean;
  message: string;
  backupPath?: string;
}

function userHome(): string {
  return process.env.COMPO_HOME_DIR || homedir();
}

/** OS config directory holding `compo/mcp-settings.json`. */
export function mcpConfigDir(): string {
  if (process.env.COMPO_CONFIG_DIR) return process.env.COMPO_CONFIG_DIR;
  if (process.platform === 'win32') {
    return process.env.APPDATA || join(userHome(), 'AppData', 'Roaming');
  }
  if (process.platform === 'darwin') {
    return join(userHome(), 'Library', 'Application Support');
  }
  return process.env.XDG_CONFIG_HOME || join(userHome(), '.config');
}

export function mcpSettingsPath(): string {
  return join(mcpConfigDir(), 'compo', 'mcp-settings.json');
}

/** Default shared Agent folder (`Documents/compo/Agents`). */
export function defaultAgentDir(): string {
  if (process.env.COMPO_AGENT_DIR) return process.env.COMPO_AGENT_DIR;
  return join(userHome(), 'Documents', 'compo', 'Agents');
}

export function readMcpSettings(): McpSettings {
  const p = mcpSettingsPath();
  if (!existsSync(p)) return { enabled: true, agentDir: '' };
  try {
    const raw = JSON.parse(readFileSync(p, 'utf8')) as Record<string, unknown>;
    return {
      enabled: typeof raw.enabled === 'boolean' ? raw.enabled : true,
      agentDir: typeof raw.agentDir === 'string' ? raw.agentDir.trim() : '',
    };
  } catch {
    return { enabled: true, agentDir: '' };
  }
}

export function writeMcpSettings(patch: Partial<McpSettings>): McpSettings {
  const cur = readMcpSettings();
  const next: McpSettings = {
    enabled: typeof patch.enabled === 'boolean' ? patch.enabled : cur.enabled,
    agentDir: typeof patch.agentDir === 'string' ? patch.agentDir.trim() : cur.agentDir,
  };
  const p = mcpSettingsPath();
  mkdirSync(dirname(p), { recursive: true });
  const tmp = `${p}.tmp`;
  writeFileSync(tmp, JSON.stringify(next, null, 2) + '\n', 'utf8');
  renameSync(tmp, p);
  return next;
}

/** Returns null when MCP control is allowed, or a clear error message naming Settings. */
export function mcpGateError(): string | null {
  const s = readMcpSettings();
  if (s.enabled) return null;
  return 'MCP control is disabled in compo Settings (设置 › AI / MCP) — enable "允许外部 AI 通过 MCP 控制 compo" to continue.';
}

/** Resolve and lazily create the Agent workspace folder (fail-closed if unwritable). */
export function ensureAgentDir(settings: McpSettings = readMcpSettings()): AgentFoldersInfo {
  const isDefault = !settings.agentDir;
  const agentDir = isDefault ? defaultAgentDir() : settings.agentDir;
  let writable = false;
  try {
    mkdirSync(agentDir, { recursive: true });
    writable = existsSync(agentDir);
  } catch {
    writable = false;
  }
  return {
    enabled: settings.enabled,
    agentDir,
    isDefault,
    writable,
    configPath: mcpSettingsPath(),
  };
}

// ── AI client config paths & surgical connect/disconnect ───────────────────

export function clientConfigPath(client: McpClientId): string {
  const home = userHome();
  switch (client) {
    case 'codex':
      return join(home, '.codex', 'config.toml');
    case 'claudeDesktop':
      if (process.platform === 'win32') {
        const appData = process.env.COMPO_CONFIG_DIR || process.env.APPDATA || join(home, 'AppData', 'Roaming');
        return join(appData, 'Claude', 'claude_desktop_config.json');
      }
      if (process.platform === 'darwin') {
        return join(home, 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json');
      }
      return join(process.env.XDG_CONFIG_HOME || join(home, '.config'), 'Claude', 'claude_desktop_config.json');
    case 'cursor':
      return join(home, '.cursor', 'mcp.json');
  }
}

export function serverCommandSpec(binaryPath: string, isNative: boolean): { command: string; args: string[] } {
  if (isNative) return { command: binaryPath, args: ['mcp'] };
  return { command: 'npx', args: ['tsx', binaryPath] };
}

/** Match a `[mcp_servers.compo]` TOML section (to next `[...]` header or EOF). */
const CODEX_SECTION_RE = /(?:^|\r?\n)\[mcp_servers\.compo\][^\n]*(?:\r?\n(?!\[)[^\n]*)*/g;

function tomlEscape(s: string): string {
  return s.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

export function mergeCodexToml(existing: string, spec: { command: string; args: string[] } | null): string {
  const stripped = existing.replace(CODEX_SECTION_RE, '').replace(/\s+$/, '');
  if (!spec) return stripped ? `${stripped}\n` : '';
  const argsToml = spec.args.map((a) => `"${tomlEscape(a)}"`).join(', ');
  const block = `[mcp_servers.compo]\ncommand = "${tomlEscape(spec.command)}"\nargs = [${argsToml}]\n`;
  return stripped ? `${stripped}\n\n${block}` : block;
}

export function hasCodexCompo(text: string): boolean {
  return /(?:^|\r?\n)\[mcp_servers\.compo\](?:\s|$)/.test(text);
}

export function mergeJsonMcpServers(
  existing: string,
  spec: { command: string; args: string[] } | null,
): string {
  const trimmed = existing.trim();
  const root: Record<string, unknown> = trimmed ? (JSON.parse(trimmed) as Record<string, unknown>) : {};
  if (typeof root !== 'object' || root === null || Array.isArray(root)) {
    throw new Error('config root must be a JSON object');
  }
  const servers =
    typeof root.mcpServers === 'object' && root.mcpServers !== null && !Array.isArray(root.mcpServers)
      ? { ...(root.mcpServers as Record<string, unknown>) }
      : {};
  if (spec) {
    servers.compo = { command: spec.command, args: spec.args };
    root.mcpServers = servers;
  } else {
    delete servers.compo;
    if (Object.keys(servers).length > 0) root.mcpServers = servers;
    else delete root.mcpServers;
  }
  return JSON.stringify(root, null, 2) + '\n';
}

export function hasJsonCompo(text: string): boolean {
  try {
    const root = JSON.parse(text) as { mcpServers?: Record<string, unknown> };
    return Boolean(root && typeof root === 'object' && root.mcpServers && 'compo' in root.mcpServers);
  } catch {
    return false;
  }
}

/** Whether a disconnect result holds nothing: an empty TOML body, or a JSON
 *  object with no keys (`{}` is what `mergeJsonMcpServers` writes for an
 *  empty root). Anything else is a config the user still has settings in,
 *  and one that does not parse is never treated as empty. */
export function isEmptiedConfig(client: McpClientId, text: string): boolean {
  if (client === 'codex') return text.trim() === '';
  try {
    const v = JSON.parse(text) as unknown;
    return typeof v === 'object' && v !== null && !Array.isArray(v) && Object.keys(v).length === 0;
  } catch {
    return false;
  }
}

export function inspectMcpClients(): Record<McpClientId, McpClientStatus> {
  const check = (client: McpClientId): McpClientStatus => {
    const configPath = clientConfigPath(client);
    const detected = existsSync(configPath) || existsSync(dirname(configPath));
    let connected = false;
    if (existsSync(configPath)) {
      try {
        const raw = readFileSync(configPath, 'utf8');
        connected = client === 'codex' ? hasCodexCompo(raw) : hasJsonCompo(raw);
      } catch {
        connected = false;
      }
    }
    return { detected, connected, configPath };
  };
  return {
    codex: check('codex'),
    claudeDesktop: check('claudeDesktop'),
    cursor: check('cursor'),
  };
}

export function connectMcpClient(
  client: McpClientId,
  connect: boolean,
  binaryPath: string,
  isNative: boolean,
): McpConnectResult {
  const configPath = clientConfigPath(client);
  const spec = connect ? serverCommandSpec(binaryPath, isNative) : null;
  let existing = '';
  let backupPath: string | undefined;
  if (existsSync(configPath)) {
    existing = readFileSync(configPath, 'utf8');
    const bak = `${configPath}.compo.bak`;
    if (!existsSync(bak)) {
      copyFileSync(configPath, bak);
    }
    backupPath = bak;
  } else if (!connect) {
    return { ok: true, message: '未找到配置文件，无需断开。' };
  } else {
    mkdirSync(dirname(configPath), { recursive: true });
  }
  const updated = client === 'codex' ? mergeCodexToml(existing, spec) : mergeJsonMcpServers(existing, spec);
  // A disconnect that leaves nothing (the file was created by a first-time
  // connect and held only compo) removes the file rather than leaving an
  // empty one behind: a 0-byte config.toml, or a `{}` a client reads as a
  // valid-but-empty config. The backup existed to undo the connect and has
  // no purpose once the file is gone, so it goes too.
  if (!connect && isEmptiedConfig(client, updated)) {
    rmSync(configPath, { force: true });
    rmSync(`${configPath}.compo.bak`, { force: true });
    return { ok: true, message: `已移除 ${configPath}（其中只剩 compo，断开后不再保留空文件）。` };
  }
  const tmp = `${configPath}.compo.tmp`;
  writeFileSync(tmp, updated, 'utf8');
  renameSync(tmp, configPath);
  return {
    ok: true,
    message: connect ? `已写入 ${configPath}（重启对应 AI 客户端后生效）。` : `已从 ${configPath} 移除 compo MCP。`,
    ...(backupPath ? { backupPath } : {}),
  };
}

export function buildMcpHostInfo(binaryPath: string, isNative: boolean): McpHostInfo {
  const s = readMcpSettings();
  const defDir = defaultAgentDir();
  return {
    enabled: s.enabled,
    agentDir: s.agentDir || defDir,
    defaultAgentDir: defDir,
    configPath: mcpSettingsPath(),
    binaryPath,
    isNative,
    clients: inspectMcpClients(),
  };
}

/**
 * Dual-target editor preferences (localStorage-backed) and MCP snippet builders.
 * Pure TypeScript — zero DOM/Node dependencies so unit tests run directly.
 */

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface NewDocPrefs {
  width: number;
  height: number;
  unit: 'px' | 'cm' | 'in';
  dpi: number;
  orient: 'h' | 'v';
  bg: 'transparent' | 'white' | 'black' | 'fg';
}

export interface BrushPrefs {
  size: number;
  hardness: number;
  opacity: number;
  flow: number;
  pressureSize: boolean;
  smoothing: number;
  smoothingMode: 'off' | 'ease' | 'pulled' | 'oneEuro';
  v2Extras: Record<string, unknown>;
}

export interface McpSnippetInput {
  binaryPath: string;
  isNative: boolean;
}

export interface McpSnippets {
  claudeCodeCmd: string;
  codexToml: string;
  jsonConfig: string;
}

export const NEW_DOC_PREFS_KEY = 'compo.newDoc';
export const BRUSH_PREFS_KEY = 'compo.brushPrefs';

export const DEFAULT_NEW_DOC_PREFS: NewDocPrefs = {
  width: 1920,
  height: 1080,
  unit: 'px',
  dpi: 72,
  orient: 'h',
  bg: 'transparent',
};

export const DEFAULT_BRUSH_PREFS: BrushPrefs = {
  size: 40,
  hardness: 0.8,
  opacity: 1,
  flow: 0.5,
  pressureSize: false,
  smoothing: 0.5,
  smoothingMode: 'ease',
  v2Extras: {},
};

const clampNum = (v: unknown, lo: number, hi: number, fallback: number): number =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : fallback;

export function loadNewDocPrefs(storage: StorageLike | null | undefined): NewDocPrefs {
  if (!storage) return { ...DEFAULT_NEW_DOC_PREFS };
  try {
    const raw = JSON.parse(storage.getItem(NEW_DOC_PREFS_KEY) ?? 'null') as Record<string, unknown> | null;
    if (!raw || typeof raw !== 'object') return { ...DEFAULT_NEW_DOC_PREFS };
    const unit = raw.unit === 'cm' || raw.unit === 'in' ? raw.unit : 'px';
    const orient = raw.orient === 'v' ? 'v' : 'h';
    const bg = raw.bg === 'white' || raw.bg === 'black' || raw.bg === 'fg' ? raw.bg : 'transparent';
    const maxDim = unit === 'px' ? 30000 : 1000;
    const minDim = unit === 'px' ? 1 : 0.1;
    return {
      width: clampNum(raw.width, minDim, maxDim, DEFAULT_NEW_DOC_PREFS.width),
      height: clampNum(raw.height, minDim, maxDim, DEFAULT_NEW_DOC_PREFS.height),
      unit,
      dpi: Math.round(clampNum(raw.dpi, 18, 2400, DEFAULT_NEW_DOC_PREFS.dpi)),
      orient,
      bg,
    };
  } catch {
    return { ...DEFAULT_NEW_DOC_PREFS };
  }
}

export function saveNewDocPrefs(storage: StorageLike | null | undefined, prefs: NewDocPrefs): void {
  if (!storage) return;
  try {
    storage.setItem(NEW_DOC_PREFS_KEY, JSON.stringify(prefs));
  } catch { /* best-effort */ }
}

export function loadBrushPrefs(storage: StorageLike | null | undefined): BrushPrefs {
  if (!storage) return { ...DEFAULT_BRUSH_PREFS, v2Extras: {} };
  try {
    const raw = JSON.parse(storage.getItem(BRUSH_PREFS_KEY) ?? 'null') as Record<string, unknown> | null;
    if (!raw || typeof raw !== 'object') return { ...DEFAULT_BRUSH_PREFS, v2Extras: {} };
    const mode =
      raw.smoothingMode === 'off' || raw.smoothingMode === 'pulled' || raw.smoothingMode === 'oneEuro'
        ? raw.smoothingMode
        : 'ease';
    const extras =
      raw.v2Extras && typeof raw.v2Extras === 'object' && !Array.isArray(raw.v2Extras)
        ? { ...(raw.v2Extras as Record<string, unknown>) }
        : {};
    return {
      size: Math.round(clampNum(raw.size, 1, 800, DEFAULT_BRUSH_PREFS.size)),
      hardness: clampNum(raw.hardness, 0, 1, DEFAULT_BRUSH_PREFS.hardness),
      opacity: clampNum(raw.opacity, 0.01, 1, DEFAULT_BRUSH_PREFS.opacity),
      flow: clampNum(raw.flow, 0.01, 1, DEFAULT_BRUSH_PREFS.flow),
      pressureSize: typeof raw.pressureSize === 'boolean' ? raw.pressureSize : DEFAULT_BRUSH_PREFS.pressureSize,
      smoothing: clampNum(raw.smoothing, 0, 1, DEFAULT_BRUSH_PREFS.smoothing),
      smoothingMode: mode,
      v2Extras: extras,
    };
  } catch {
    return { ...DEFAULT_BRUSH_PREFS, v2Extras: {} };
  }
}

export function saveBrushPrefs(storage: StorageLike | null | undefined, prefs: BrushPrefs): void {
  if (!storage) return;
  try {
    storage.setItem(BRUSH_PREFS_KEY, JSON.stringify(prefs));
  } catch { /* best-effort */ }
}

export function resetEditorPrefs(storage: StorageLike | null | undefined): void {
  if (!storage) return;
  try {
    storage.removeItem(NEW_DOC_PREFS_KEY);
    storage.removeItem(BRUSH_PREFS_KEY);
  } catch { /* best-effort */ }
}

function tomlEscape(s: string): string {
  return s.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

export function buildMcpSnippets(info: McpSnippetInput): McpSnippets {
  const command = info.isNative ? info.binaryPath : 'npx';
  const args = info.isNative ? ['mcp'] : ['tsx', info.binaryPath];
  const claudeCodeCmd = info.isNative
    ? `claude mcp add compo -- "${info.binaryPath}" mcp`
    : `claude mcp add compo -- npx tsx "${info.binaryPath}"`;
  const argsToml = args.map((a) => `"${tomlEscape(a)}"`).join(', ');
  const codexToml = `[mcp_servers.compo]\ncommand = "${tomlEscape(command)}"\nargs = [${argsToml}]`;
  const jsonConfig = JSON.stringify({ mcpServers: { compo: { command, args } } }, null, 2);
  return { claudeCodeCmd, codexToml, jsonConfig };
}

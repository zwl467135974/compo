/**
 * Project IO behind a Backend interface with two implementations: the Tauri
 * shell's IPC (native dialogs, real fs) and the browser dev server's
 * /dev-api (jail: repo root). Everything above this file is backend-agnostic.
 */

export interface ProjectData {
  dir: string;
  manifest: unknown;
  /** relPath -> data URL, covering every layer image and mask. */
  files: Record<string, string>;
}

export interface ImportedFile {
  name: string;
  /** browser picker: bytes in hand already */
  bytes?: Uint8Array;
  /** tauri picker: the file stays on disk, pulled in chunks via readBytesChunk */
  path?: string;
  size?: number;
}

/** mtime + size of one file — what tells an external write from our own */
export interface FileStat {
  mtimeMs: number;
  size: number;
}

/** The manifest and every file under images/, statted in one call: the
 *  external watch learns not only THAT an agent wrote, but which pixels. */
export interface ProjectStat {
  manifest: FileStat | null;
  /** project-relative, forward slashes */
  files: Record<string, FileStat>;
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

export interface Backend {
  pickProject(): Promise<string | null>;
  pickSaveDir(): Promise<string | null>;
  readProject(dir: string): Promise<ProjectData>;
  /** one referenced file's bytes — the lazy asset cache decodes layer PNGs
   *  on demand instead of holding every bitmap for the session */
  readProjectImage(dir: string, rel: string): Promise<Uint8Array>;
  /** the manifest alone, as JSON — the external watch reads an agent's write
   *  without shipping every pixel (readProject sends the whole project) */
  readManifest(dir: string): Promise<unknown | null>;
  /** manifest + images/ stats for external-change detection */
  statProject(dir: string): Promise<ProjectStat | null>;
  writeManifest(dir: string, manifestJson: string): Promise<void>;
  writeImage(dir: string, rel: string, dataUrl: string): Promise<void>;
  /** batched writeImage — big imports otherwise pay one IPC round-trip per layer PNG */
  writeImages(dir: string, items: Array<{ rel: string; dataUrl: string }>): Promise<void>;
  copyImage(dir: string, srcRel: string, dstRel: string): Promise<void>;
  /** the entries directly under one project folder ("" = the project root),
   *  by name — the history snapshots live in `snapshots/`, and statProject
   *  walks images/ only. A folder that does not exist reads as empty. */
  listProjectDir(dir: string, rel: string): Promise<string[]>;
  /** removes a file or a folder inside a project: a file the hygiene dialog
   *  deleted, a snapshot that is done with. Never the root, never manifest.json. */
  deleteProjectPath(dir: string, rel: string): Promise<void>;
  saveProjectAs(dstDir: string, manifestJson: string, files: Record<string, string>): Promise<void>;
  /** native open dialog for images/psd; empty in the browser (use <input type=file>) */
  pickImportFiles(): Promise<ImportedFile[]>;
  /** one bounded base64 chunk of a picked file (tauri only) — multi-GB files
   *  must never ride a single IPC message */
  readBytesChunk(path: string, offset: number, len: number): Promise<string>;
  /** silent home for cold-start untitled projects (文档/compo; tauri only) */
  defaultProjectsDir(): Promise<string | null>;
  /** native save dialog + write; browser downloads instead */
  exportFile(name: string, dataUrl: string): Promise<void>;
  /** manifest file stats for external-change detection */
  statManifest(dir: string): Promise<{ mtimeMs: number; size: number } | null>;
  /** CMYK output profiles installed on this machine (for soft proofing). */
  cmykProfiles(): Promise<Array<{ name: string; size: number }>>;
  /** One installed CMYK profile's bytes, base64 (name from cmykProfiles). */
  cmykProfileBytes(name: string): Promise<string>;
  /** OS window title (tauri); the dev fallback sets document.title */
  setWindowTitle(title: string): void;
  /** Local MCP access toggle, default/configured Agent folder, and AI client statuses */
  mcpInfo?(): Promise<McpHostInfo>;
  setMcpSettings?(patch: { enabled?: boolean; agentDir?: string }): Promise<McpHostInfo>;
  pickAgentDir?(): Promise<string | null>;
  connectMcpClient?(client: McpClientId, connect: boolean): Promise<McpConnectResult>;
}

interface TauriGlobal {
  core: { invoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> };
}

function tauriBackend(): Backend {
  const t = (window as unknown as { __TAURI__: TauriGlobal }).__TAURI__;
  const invoke = <T>(cmd: string, args?: Record<string, unknown>) => t.core.invoke<T>(cmd, args);
  return {
    pickProject: () => invoke<string | null>('pick_project'),
    pickSaveDir: () => invoke<string | null>('pick_save_dir'),
    readProject: (dir) => invoke<ProjectData>('read_project', { dir }),
    readProjectImage: async (dir, rel) => {
      const b64 = await invoke<string>('read_project_file', { dir, rel });
      const bin = atob(b64);
      const out = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
      return out;
    },
    readManifest: async (dir) => (await invoke<unknown | null>('read_manifest', { dir })) ?? null,
    statProject: (dir) => invoke<ProjectStat | null>('project_stat', { dir }),
    writeManifest: (dir, manifestJson) => invoke<void>('write_manifest', { dir, json: manifestJson }),
    writeImage: (dir, rel, dataUrl) => invoke<void>('write_image', { dir, rel, dataUrl }),
    writeImages: (dir, items) => invoke<void>('write_images', { dir, items }),
    copyImage: (dir, srcRel, dstRel) => invoke<void>('copy_image', { dir, src: srcRel, dst: dstRel }),
    listProjectDir: (dir, rel) => invoke<string[]>('list_project_dir', { dir, rel }),
    deleteProjectPath: (dir, rel) => invoke<void>('delete_project_path', { dir, rel }),
    saveProjectAs: async (dstDir, manifestJson, files) => {
      await invoke('save_project_as', { dst: dstDir, json: manifestJson, files });
    },
    pickImportFiles: () => invoke<ImportedFile[]>('pick_import_files'),
    readBytesChunk: (path, offset, len) => invoke<string>('read_bytes_chunk', { path, offset, len }),
    defaultProjectsDir: () => invoke<string | null>('default_projects_dir'),
    exportFile: (name, dataUrl) => invoke<void>('export_file', { name, dataUrl }),
    statManifest: (dir) => invoke<{ mtimeMs: number; size: number } | null>('manifest_stat', { dir }),
    cmykProfiles: () => invoke<Array<{ name: string; size: number }>>('cmyk_profile_list'),
    cmykProfileBytes: (name) => invoke<string>('cmyk_profile_bytes', { name }),
    setWindowTitle: (title) => { void invoke<void>('set_window_title', { title }); },
    mcpInfo: () => invoke<McpHostInfo>('mcp_host_info'),
    setMcpSettings: (patch) => invoke<McpHostInfo>('set_mcp_settings', {
      enabled: patch.enabled ?? null,
      agentDir: patch.agentDir ?? null,
    }),
    pickAgentDir: () => invoke<string | null>('pick_agent_dir'),
    connectMcpClient: (client, connect) => invoke<McpConnectResult>('connect_mcp_client', { client, connect }),
  };
}

function devBackend(): Backend {
  const post = async (url: string, body: unknown): Promise<void> => {
    const res = await fetch(`/dev-api${url}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error(`${url}: ${(await res.text()) || res.statusText}`);
  };
  return {
    // no native dialogs in a browser — the start overlay asks for ?project=
    pickProject: async () => null,
    pickSaveDir: async () => null,
    pickImportFiles: async () => {
      // test support: `?devfile=<repo-relative path>` feeds one file straight
      // through the real picker path (header peek, big-file guard, import) so
      // an automated browser run can open a PSD without touching the dialog
      const devFile = new URLSearchParams(location.search).get('devfile');
      if (devFile) {
        const res = await fetch(`/dev-api/read-file?path=${encodeURIComponent(devFile)}`);
        if (!res.ok) throw new Error(`read-file: ${(await res.text()) || res.statusText}`);
        const bytes = new Uint8Array(await res.arrayBuffer());
        return [{ name: devFile.split('/').pop() ?? devFile, bytes }];
      }
      // browser: file input
      return new Promise((resolve) => {
        const input = document.createElement('input');
        input.type = 'file';
        input.multiple = true;
        input.accept = '.png,.jpg,.jpeg,.webp,.svg,.psd,.psb,.heic,.heif,.hif,.cr2,.cr3,.nef,.arw,.dng,.orf,.rw2,.raf,.pef,.srw,.x3f';
        input.addEventListener('change', () => {
          const files = Array.from(input.files ?? []);
          // raw bytes — base64-encoding hundreds of MB here blocks/kills the
          // renderer (and a spread-based encoder throws above ~64 KB anyway)
          Promise.all(files.map(async (f) => ({
            name: f.name,
            bytes: new Uint8Array(await f.arrayBuffer()),
          }))).then(resolve);
        });
        input.click();
      });
    },
    readBytesChunk: async () => {
      throw new Error('readBytesChunk 仅桌面版可用');
    },
    defaultProjectsDir: async () => null,
    exportFile: (name, dataUrl) => {
      // dev hook — the UI-suite's export cards read the bytes back
      (window as unknown as { __lastExport?: { name: string; dataUrl: string } }).__lastExport = { name, dataUrl };
      const a = document.createElement('a');
      a.href = dataUrl;
      a.download = name;
      a.click();
      return Promise.resolve();
    },
    statManifest: async (dir) => {
      const res = await fetch(`/dev-api/manifest-stat?dir=${encodeURIComponent(dir)}`);
      if (!res.ok) return null;
      return (await res.json()) as { mtimeMs: number; size: number };
    },
    readProject: async (dir) => {
      const res = await fetch(`/dev-api/project?dir=${encodeURIComponent(dir)}`);
      if (!res.ok) throw new Error(`read: ${(await res.text()) || res.statusText}`);
      return (await res.json()) as ProjectData;
    },
    readProjectImage: async (dir, rel) => {
      // the dev fs jail is repo-relative; project dirs live inside it
      const res = await fetch(`/dev-api/read-file?path=${encodeURIComponent(`${dir}/${rel}`)}`);
      if (!res.ok) throw new Error(`read-file ${rel}: ${(await res.text()) || res.statusText}`);
      return new Uint8Array(await res.arrayBuffer());
    },
    readManifest: async (dir) => {
      const res = await fetch(`/dev-api/manifest-read?dir=${encodeURIComponent(dir)}`);
      return res.ok ? ((await res.json()) as { manifest: unknown }).manifest : null;
    },
    statProject: async (dir) => {
      const res = await fetch(`/dev-api/project-stat?dir=${encodeURIComponent(dir)}`);
      return res.ok ? ((await res.json()) as ProjectStat) : null;
    },
    writeManifest: (dir, manifestJson) => post('/manifest', { dir, json: manifestJson }),
    writeImage: (dir, rel, dataUrl) => post('/write-image', { dir, rel, dataUrl }),
    writeImages: (dir, items) => post('/write-images', { dir, items }),
    copyImage: (dir, srcRel, dstRel) => post('/copy-image', { dir, src: srcRel, dst: dstRel }),
    listProjectDir: async (dir, rel) => {
      const res = await fetch(`/dev-api/list-dir?dir=${encodeURIComponent(dir)}&rel=${encodeURIComponent(rel)}`);
      if (!res.ok) throw new Error(`list-dir ${rel}: ${(await res.text()) || res.statusText}`);
      return (await res.json()) as string[];
    },
    deleteProjectPath: (dir, rel) => post('/delete-path', { dir, rel }),
    saveProjectAs: async (dstDir, manifestJson, files) => post('/save-as', { dst: dstDir, json: manifestJson, files }),
    cmykProfiles: async () => {
      const res = await fetch('/dev-api/cmyk-profiles');
      if (!res.ok) throw new Error(`cmyk-profiles: ${(await res.text()) || res.statusText}`);
      return (await res.json()) as Array<{ name: string; size: number }>;
    },
    cmykProfileBytes: async (name) => {
      const res = await fetch(`/dev-api/cmyk-profile?name=${encodeURIComponent(name)}`);
      if (!res.ok) throw new Error(`cmyk-profile: ${(await res.text()) || res.statusText}`);
      return ((await res.json()) as { bytes: string }).bytes;
    },
    setWindowTitle: (title) => { document.title = title; },
    mcpInfo: async () => {
      const res = await fetch('/dev-api/mcp-info');
      if (!res.ok) throw new Error(`mcp-info: ${(await res.text()) || res.statusText}`);
      return (await res.json()) as McpHostInfo;
    },
    setMcpSettings: async (patch) => {
      const res = await fetch('/dev-api/mcp-settings', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(patch),
      });
      if (!res.ok) throw new Error(`mcp-settings: ${(await res.text()) || res.statusText}`);
      return (await res.json()) as McpHostInfo;
    },
    pickAgentDir: async () => null,
    connectMcpClient: async (client, connect) => {
      const res = await fetch('/dev-api/mcp-connect', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ client, connect }),
      });
      if (!res.ok) throw new Error(`mcp-connect: ${(await res.text()) || res.statusText}`);
      return (await res.json()) as McpConnectResult;
    },
  };
}

export function detectBackend(): Backend {
  return (window as unknown as { __TAURI__?: TauriGlobal }).__TAURI__ ? tauriBackend() : devBackend();
}

/** Every write of a project file passes here first: `before` is the
 *  document's copy-on-write for its history snapshots — a snapshot that
 *  still shows the file's current bytes keeps them before they are replaced.
 *  Wrapping the backend rather than the call sites is what makes that true
 *  of all of them, in the document model and out of it. */
export function withOverwriteGuard(backend: Backend, before: (rel: string) => Promise<void>): Backend {
  const guarded = async <T>(rel: string, write: () => Promise<T>): Promise<T> => {
    await before(rel);
    return write();
  };
  return {
    ...backend,
    writeImage: (dir, rel, dataUrl) => guarded(rel, () => backend.writeImage(dir, rel, dataUrl)),
    writeImages: async (dir, items) => {
      for (const item of items) await before(item.rel);
      await backend.writeImages(dir, items);
    },
    copyImage: (dir, srcRel, dstRel) => guarded(dstRel, () => backend.copyImage(dir, srcRel, dstRel)),
  };
}

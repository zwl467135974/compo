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

export interface Backend {
  pickProject(): Promise<string | null>;
  pickSaveDir(): Promise<string | null>;
  readProject(dir: string): Promise<ProjectData>;
  writeManifest(dir: string, manifestJson: string): Promise<void>;
  writeImage(dir: string, rel: string, dataUrl: string): Promise<void>;
  copyImage(dir: string, srcRel: string, dstRel: string): Promise<void>;
  saveProjectAs(dstDir: string, manifestJson: string, files: Record<string, string>): Promise<void>;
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
    writeManifest: (dir, manifestJson) => invoke<void>('write_manifest', { dir, json: manifestJson }),
    writeImage: (dir, rel, dataUrl) => invoke<void>('write_image', { dir, rel, dataUrl }),
    copyImage: (dir, srcRel, dstRel) => invoke<void>('copy_image', { dir, src: srcRel, dst: dstRel }),
    saveProjectAs: async (dstDir, manifestJson, files) => {
      await invoke('save_project_as', { dst: dstDir, json: manifestJson, files });
    },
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
    readProject: async (dir) => {
      const res = await fetch(`/dev-api/project?dir=${encodeURIComponent(dir)}`);
      if (!res.ok) throw new Error(`read: ${(await res.text()) || res.statusText}`);
      return (await res.json()) as ProjectData;
    },
    writeManifest: (dir, manifestJson) => post('/manifest', { dir, json: manifestJson }),
    writeImage: (dir, rel, dataUrl) => post('/write-image', { dir, rel, dataUrl }),
    copyImage: (dir, srcRel, dstRel) => post('/copy-image', { dir, src: srcRel, dst: dstRel }),
    saveProjectAs: async (dstDir, manifestJson, files) => post('/save-as', { dst: dstDir, json: manifestJson, files }),
  };
}

export function detectBackend(): Backend {
  return (window as unknown as { __TAURI__?: TauriGlobal }).__TAURI__ ? tauriBackend() : devBackend();
}

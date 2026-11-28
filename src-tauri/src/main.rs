// compo editor — Tauri shell providing file IO for the WebView editor app.
// The compositor core is TypeScript running in the webview (editor/); this
// side is dialogs, project reading (manifest + referenced pixels as data
// URLs), atomic manifest writes, image copies and save-as.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine;
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager};
use tauri_plugin_dialog::DialogExt;

#[derive(serde::Serialize)]
struct ProjectData {
    dir: String,
    manifest: serde_json::Value,
    /// relPath -> data URL, covering every layer image and mask */
    files: HashMap<String, String>,
}

/// Mirrors the engine's path jail: project-relative, no `..`, no absolutes.
fn safe_join(root: &Path, rel: &str) -> Result<PathBuf, String> {
    // a rooted path without a drive (`/Windows/…`) is not "absolute" on
    // Windows, and joining it would replace everything but the drive: it
    // would climb out of the project to the drive's root
    if rel.is_empty()
        || Path::new(rel).is_absolute()
        || Path::new(rel).has_root()
        || rel.split(['/', '\\']).any(|s| s == "..")
    {
        return Err(format!("unsafe path: {rel}"));
    }
    Ok(root.join(rel))
}

fn collect_referenced(manifest: &serde_json::Value) -> Vec<String> {
    let mut files = Vec::new();
    if let Some(layers) = manifest.get("layers").and_then(|l| l.as_array()) {
        for layer in layers {
            if let Some(file) = layer.get("imageFile").and_then(|v| v.as_str()) {
                files.push(file.to_string());
            }
            if let Some(file) = layer.pointer("/mask/file").and_then(|v| v.as_str()) {
                files.push(file.to_string());
            }
        }
    }
    files
}

fn read_dir_string(p: &Path) -> Result<String, String> {
    fs::read_to_string(p).map_err(|e| format!("{p:?}: {e}"))
}

fn read_bytes(p: &Path) -> Result<Vec<u8>, String> {
    fs::read(p).map_err(|e| format!("{p:?}: {e}"))
}

// The blocking pickers must never share a thread with the event loop
// (deadlock — the dialog cannot pump while the caller waits), so every
// dialog command offloads to the blocking pool and awaits the result.

/// Tracks the document in the OS window/taskbar title (PS: filename @ zoom%).
#[tauri::command]
fn set_window_title(app: AppHandle, title: String) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.set_title(&title);
    }
}

#[tauri::command]
async fn pick_project(app: AppHandle) -> Option<String> {
    tauri::async_runtime::spawn_blocking(move || {
        app.dialog()
            .file()
            .set_title("打开项目 — 选择一个 .compo 项目文件夹")
            .blocking_pick_folder()
            .and_then(|p| p.as_path().map(|p| p.to_string_lossy().to_string()))
    })
    .await
    .unwrap_or(None)
}

#[tauri::command]
async fn pick_save_dir(app: AppHandle) -> Option<String> {
    tauri::async_runtime::spawn_blocking(move || {
        app.dialog()
            .file()
            .set_title("选择保存位置 — 新建一个项目文件夹")
            .blocking_pick_folder()
            .and_then(|p| p.as_path().map(|p| p.to_string_lossy().to_string()))
    })
    .await
    .unwrap_or(None)
}

#[tauri::command]
async fn pick_import_files(app: AppHandle) -> Vec<ImportedFile> {
    tauri::async_runtime::spawn_blocking(move || {
        let files = app
            .dialog()
            .file()
            .add_filter("图像/PSD/PSB/SVG/RAW/HEIC", &["png", "jpg", "jpeg", "webp", "psd", "psb", "svg", "heic", "heif", "hif", "cr2", "cr3", "nef", "arw", "dng", "orf", "rw2", "raf", "pef", "srw", "x3f"])
            .blocking_pick_files();
        let mut out = Vec::new();
        if let Some(paths) = files {
            for p in paths {
                if let Some(path) = p.as_path() {
                    let name = path
                        .file_name()
                        .map(|n| n.to_string_lossy().to_string())
                        .unwrap_or_default();
                    // The CONTENT must never ride this IPC call: a multi-GB
                    // base64 string exceeds the webview's max string length
                    // and dies before the page sees anything. Return metadata
                    // only; the page pulls bytes in bounded chunks.
                    let size = fs::metadata(path).map(|m| m.len()).unwrap_or(0);
                    let canonical = path.canonicalize().unwrap_or_else(|_| path.to_path_buf());
                    if let Ok(mut allow) = app.state::<PickedPaths>().0.lock() {
                        allow.insert(canonical);
                    }
                    out.push(ImportedFile {
                        name,
                        path: path.to_string_lossy().to_string(),
                        size,
                    });
                }
            }
        }
        out
    })
    .await
    .unwrap_or_default()
}

#[derive(serde::Serialize)]
struct ImportedFile {
    name: String,
    path: String,
    size: u64,
}

/// Reads must stay jailed to files the picker handed out this session —
/// otherwise any script in the page could read arbitrary disk locations.
#[derive(Default)]
struct PickedPaths(std::sync::Mutex<std::collections::HashSet<PathBuf>>);

/// Where cold-start image opens put their untitled project. Asking the user
/// for a folder right after they picked an image reads as the app stalling
/// (PS never asks) — 文档/compo is created silently instead.
#[tauri::command]
fn default_projects_dir(app: AppHandle) -> Option<String> {
    let docs = app.path().document_dir().ok()?;
    let dir = docs.join("compo");
    fs::create_dir_all(&dir).ok()?;
    Some(dir.to_string_lossy().to_string())
}

#[tauri::command]
fn read_bytes_chunk(state: tauri::State<PickedPaths>, path: String, offset: u64, len: u32) -> Result<String, String> {
    let canonical = PathBuf::from(&path).canonicalize().map_err(|e| e.to_string())?;
    let allowed = state
        .0
        .lock()
        .map_err(|_| "state poisoned".to_string())?
        .contains(&canonical);
    if !allowed {
        return Err(format!("{path}: 未通过文件选择器授权，拒绝读取"));
    }
    use std::io::{Read, Seek, SeekFrom};
    let mut f = fs::File::open(&canonical).map_err(|e| format!("{path}: {e}"))?;
    f.seek(SeekFrom::Start(offset)).map_err(|e| e.to_string())?;
    let mut buf = vec![0u8; len as usize];
    f.read_exact(&mut buf).map_err(|e| format!("{path} 偏移 {offset}: {e}"))?;
    Ok(BASE64.encode(buf))
}

#[tauri::command]
async fn export_file(app: AppHandle, name: String, data_url: String) -> Result<(), String> {
    let (app2, name2) = (app.clone(), name.clone());
    tauri::async_runtime::spawn_blocking(move || export_file_impl(app2, name2, data_url))
        .await
        .map_err(|e| e.to_string())?
}

fn export_file_impl(app: AppHandle, name: String, data_url: String) -> Result<(), String> {
    let Some(path) = app
        .dialog()
        .file()
        .set_file_name(&name)
        .blocking_pick_file()
        .and_then(|p| p.as_path().map(|p| p.to_path_buf()))
    else {
        return Ok(()); // canceled
    };
    let Some((_, b64)) = data_url.split_once(',') else {
        return Err("not a data URL".to_string());
    };
    let bytes = BASE64.decode(b64).map_err(|e| e.to_string())?;
    fs::write(path, bytes).map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
fn manifest_stat(dir: String) -> Option<serde_json::Value> {
    let meta = fs::metadata(PathBuf::from(&dir).join("manifest.json")).ok()?;
    Some(serde_json::json!({
        "mtimeMs": meta.modified().ok()
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as f64)
            .unwrap_or(0.0),
        "size": meta.len(),
    }))
}

/// The manifest alone — the external watch reads an agent's write without
/// shipping every pixel (read_project sends the whole project).
#[tauri::command]
fn read_manifest(dir: String) -> Option<serde_json::Value> {
    let text = read_dir_string(&PathBuf::from(&dir).join("manifest.json")).ok()?;
    serde_json::from_str(&text).ok()
}

fn file_stat(p: &Path) -> Option<serde_json::Value> {
    let meta = fs::metadata(p).ok()?;
    Some(serde_json::json!({
        "mtimeMs": meta.modified().ok()
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as f64)
            .unwrap_or(0.0),
        "size": meta.len(),
    }))
}

/// mtime + size of the manifest and of every file under images/ — one call,
/// so the external watch can tell which pixels an agent's write changed.
#[tauri::command]
fn project_stat(dir: String) -> serde_json::Value {
    fn walk(base: &Path, rel: &str, files: &mut serde_json::Map<String, serde_json::Value>) {
        let entries = match fs::read_dir(base) {
            Ok(e) => e,
            Err(_) => return, // a project with no images yet
        };
        for entry in entries.flatten() {
            let path = entry.path();
            let child = format!("{rel}/{}", path.file_name().and_then(|s| s.to_str()).unwrap_or(""));
            if path.is_dir() {
                walk(&path, &child, files);
            } else if let Some(st) = file_stat(&path) {
                files.insert(child, st);
            }
        }
    }
    let root = PathBuf::from(&dir);
    let mut files = serde_json::Map::new();
    walk(&root.join("images"), "images", &mut files);
    serde_json::json!({ "manifest": file_stat(&root.join("manifest.json")), "files": files })
}

/// The OS color folders CMYK profiles come from — Windows' own spool folder
/// plus COMPO_CMYK_PROFILES (os-separated), mirroring src/cmyk-node.ts.
fn cmyk_profile_dirs() -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    let root = std::env::var("SystemRoot").unwrap_or_else(|_| "C:\\Windows".into());
    dirs.push(PathBuf::from(root).join("System32").join("spool").join("drivers").join("color"));
    if let Ok(extra) = std::env::var("COMPO_CMYK_PROFILES") {
        for p in extra.split(';').filter(|s| !s.is_empty()) {
            dirs.push(PathBuf::from(p));
        }
    }
    dirs
}

/// CMYK output profiles installed here (name = file stem, for soft proofing).
/// The CMYK check reads the ICC header's data color space (offset 16).
#[tauri::command]
fn cmyk_profile_list() -> Vec<CmykProfileEntry> {
    let mut out = Vec::new();
    let mut seen = std::collections::HashSet::new();
    for dir in cmyk_profile_dirs() {
        let entries = match fs::read_dir(&dir) {
            Ok(e) => e,
            Err(_) => continue,
        };
        for entry in entries.flatten() {
            let path = entry.path();
            let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("");
            if !ext.eq_ignore_ascii_case("icc") && !ext.eq_ignore_ascii_case("icm") {
                continue;
            }
            let Some(stem) = path.file_stem().and_then(|s| s.to_str()) else { continue };
            if !seen.insert(stem.to_lowercase()) {
                continue;
            }
            let is_cmyk = fs::read(&path).ok().and_then(|bytes| {
                if bytes.len() >= 132 && &bytes[16..20] == b"CMYK" { Some(()) } else { None }
            });
            if is_cmyk.is_none() {
                seen.remove(&stem.to_lowercase()); // let a same-named file elsewhere win
                continue;
            }
            if let Ok(meta) = entry.metadata() {
                out.push(CmykProfileEntry { name: stem.to_string(), size: meta.len() });
            }
        }
    }
    out.sort_by(|a, b| a.name.cmp(&b.name));
    out
}

#[derive(serde::Serialize)]
struct CmykProfileEntry {
    name: String,
    size: u64,
}

/// One installed CMYK profile's bytes, base64. Only ever reads from the
/// profile folders — the project path jail stays closed to it.
#[tauri::command]
fn cmyk_profile_bytes(name: String) -> Result<String, String> {
    for dir in cmyk_profile_dirs() {
        let entries = match fs::read_dir(&dir) {
            Ok(e) => e,
            Err(_) => continue,
        };
        for entry in entries.flatten() {
            let path = entry.path();
            let Some(stem) = path.file_stem().and_then(|s| s.to_str()) else { continue };
            if !stem.eq_ignore_ascii_case(&name) {
                continue;
            }
            let bytes = read_bytes(&path)?;
            if bytes.len() < 132 || &bytes[16..20] != b"CMYK" {
                return Err(format!("{stem} is not a CMYK profile"));
            }
            return Ok(BASE64.encode(bytes));
        }
    }
    Err(format!("no CMYK profile named {name}"))
}

#[tauri::command]
fn read_project(dir: String) -> Result<ProjectData, String> {
    let root = PathBuf::from(&dir);
    let manifest: serde_json::Value =
        serde_json::from_str(&read_dir_string(&root.join("manifest.json"))?).map_err(|e| e.to_string())?;
    let mut files = HashMap::new();
    for rel in collect_referenced(&manifest) {
        let bytes = read_bytes(&safe_join(&root, &rel)?)?;
        files.insert(rel, format!("data:image/png;base64,{}", BASE64.encode(bytes)));
    }
    Ok(ProjectData { dir, manifest, files })
}

#[tauri::command]
fn write_manifest(dir: String, json: String) -> Result<(), String> {
    let root = PathBuf::from(&dir);
    let abs = root.join("manifest.json");
    let tmp = root.join("manifest.json.tmp");
    fs::write(&tmp, json).map_err(|e| e.to_string())?;
    fs::rename(&tmp, abs).map_err(|e| e.to_string())?;
    Ok(())
}

/// One project file as base64 — the editor's lazy asset cache decodes layer
/// PNGs on demand instead of holding every bitmap for the whole session
/// (read_project ships the entire project and cannot serve a single file).
#[tauri::command]
fn read_project_file(dir: String, rel: String) -> Result<String, String> {
    let root = PathBuf::from(&dir);
    let bytes = read_bytes(&safe_join(&root, &rel)?)?;
    Ok(BASE64.encode(bytes))
}

/// Resource-dir path for an installed ML model tier (models/<name>.onnx), or
/// None when the tier is not in the installed resources — the editor's wasm
/// tier then falls back to the app assets it already ships (u2netp).
#[tauri::command]
fn ml_model_path(app: AppHandle, name: String) -> Option<String> {
    // tier ids are engine constants ([a-z0-9_-]: the face-parsing model is
    // "face-parse-r18") — no separator or dot gets through, so nothing but
    // models/<name>.onnx inside the resource dir can be reached
    if name.is_empty() || !name.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_' || c == '-') {
        return None;
    }
    let dir = app.path().resource_dir().ok()?;
    let p = dir.join("models").join(format!("{name}.onnx"));
    if p.exists() { Some(p.to_string_lossy().into_owned()) } else { None }
}

/// The sidecar engine binary: beside the app exe (the bundle's externalBin)
/// or COMPO_SIDECAR for dev runs.
fn sidecar_path(app: &AppHandle) -> Option<PathBuf> {
    if let Ok(env) = std::env::var("COMPO_SIDECAR") {
        let p = PathBuf::from(env);
        if p.exists() {
            return Some(p);
        }
    }
    let exe = std::env::current_exe().ok()?;
    let exe_dir = exe.parent()?;
    for name in ["compo-rs.exe", "compo-rs"] {
        let p = exe_dir.join(name);
        if p.exists() {
            return Some(p);
        }
    }
    let dir = app.path().resource_dir().ok()?;
    for name in ["compo-rs.exe", "compo-rs"] {
        let p = dir.join(name);
        if p.exists() {
            return Some(p);
        }
    }
    None
}

/// Native ML subject matte through the compo-rs sidecar (the shell prefers
/// native inference over wasm): rgba dataURL in, matte PNG dataURL out,
/// null when the sidecar or a model is unavailable — the editor falls back.
#[tauri::command]
fn native_matte(app: AppHandle, rgba: String, w: u32, h: u32, tier: String) -> Option<String> {
    let sidecar = sidecar_path(&app)?;
    let dir = std::env::temp_dir();
    let tag = format!("{}-{}", std::process::id(), now_millis());
    let input = dir.join(format!("compo-matte-in-{tag}.png"));
    let output = dir.join(format!("compo-matte-out-{tag}.png"));
    write_rgba_png(&input, w, h, &rgba)?;
    let tier = if tier.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_') && !tier.is_empty() { tier } else { "u2netp".into() };
    let out = std::process::Command::new(&sidecar)
        .args(["__matte", &input.to_string_lossy(), &output.to_string_lossy(), &tier])
        .env("COMPO_MODELS", app.path().resource_dir().ok()?.join("models"))
        .output()
        .ok()?;
    let _ = fs::remove_file(&input);
    if !out.status.success() {
        let _ = fs::remove_file(&output);
        return None;
    }
    let bytes = fs::read(&output).ok()?;
    let _ = fs::remove_file(&output);
    Some(format!("data:image/png;base64,{}", BASE64.encode(bytes)))
}

fn now_millis() -> u128 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0)
}

/// Straight-RGBA (hex RGBA dataURL: raw byte base64) → PNG file.
fn write_rgba_png(path: &Path, w: u32, h: u32, b64: &str) -> Option<()> {
    // accept data URLs; the payload is base64 of the raw RGBA bytes
    let payload = b64.split_once(',').map(|(_, p)| p).unwrap_or(b64);
    use base64::Engine;
    let bytes = base64::engine::general_purpose::STANDARD.decode(payload).ok()?;
    if bytes.len() != (w as usize) * (h as usize) * 4 {
        return None;
    }
    let file = fs::File::create(path).ok()?;
    let mut enc = png::Encoder::new(file, w, h);
    enc.set_color(png::ColorType::Rgba);
    enc.set_depth(png::BitDepth::Eight);
    let mut writer = enc.write_header().ok()?;
    writer.write_image_data(&bytes).ok()?;
    Some(())
}

#[tauri::command]
fn write_image(dir: String, rel: String, data_url: String) -> Result<(), String> {
    let root = PathBuf::from(&dir);
    let abs = safe_join(&root, &rel)?;
    if let Some(parent) = abs.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let Some((_, b64)) = data_url.split_once(',') else {
        return Err(format!("{rel}: not a data URL"));
    };
    let bytes = BASE64.decode(b64).map_err(|e| e.to_string())?;
    fs::write(abs, bytes).map_err(|e| e.to_string())?;
    Ok(())
}

/// Batched write_image — big PSD imports push hundreds of layer PNGs; one
/// IPC round-trip per image dominates the import time.
#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct WriteImageItem {
    rel: String,
    data_url: String,
}

#[tauri::command]
fn write_images(dir: String, items: Vec<WriteImageItem>) -> Result<(), String> {
    for item in &items {
        let root = PathBuf::from(&dir);
        let abs = safe_join(&root, &item.rel)?;
        if let Some(parent) = abs.parent() {
            fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        let Some((_, b64)) = item.data_url.split_once(',') else {
            return Err(format!("{}: not a data URL", item.rel));
        };
        let bytes = BASE64.decode(b64).map_err(|e| e.to_string())?;
        fs::write(abs, bytes).map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
fn copy_image(dir: String, src: String, dst: String) -> Result<(), String> {
    let root = PathBuf::from(&dir);
    let dst_abs = safe_join(&root, &dst)?;
    if let Some(parent) = dst_abs.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    fs::copy(safe_join(&root, &src)?, dst_abs).map_err(|e| e.to_string())?;
    Ok(())
}

/// The entries directly under one project folder ("" = the project root),
/// by name. The editor's history snapshots live in `snapshots/`, and this is
/// how it lists them — `project_stat` walks `images/` and nothing else.
#[tauri::command]
fn list_project_dir(dir: String, rel: String) -> Result<Vec<String>, String> {
    let root = PathBuf::from(&dir);
    let base = if rel.is_empty() { root } else { safe_join(&root, &rel)? };
    let mut names = Vec::new();
    for entry in fs::read_dir(base).map_err(|e| e.to_string())? {
        names.push(entry.map_err(|e| e.to_string())?.file_name().to_string_lossy().into_owned());
    }
    names.sort();
    Ok(names)
}

/// Removes a file or a folder inside a project: a file the hygiene dialog
/// deleted, a snapshot that is done with. Never the manifest (`./manifest.json`
/// is the manifest), never anything that would climb out of the project
/// (`safe_join`).
#[tauri::command]
fn delete_project_path(dir: String, rel: String) -> Result<(), String> {
    let root = PathBuf::from(&dir);
    let abs = safe_join(&root, &rel)?;
    // `./manifest.json` is the manifest too (a path's components keep a leading `.`)
    let spelled = rel.replace('\\', "/");
    if spelled.trim_start_matches("./") == "manifest.json" {
        return Err("refusing to delete manifest.json".to_string());
    }
    if !abs.exists() {
        return Ok(());
    }
    if abs.is_dir() {
        fs::remove_dir_all(abs).map_err(|e| e.to_string())?;
    } else {
        fs::remove_file(abs).map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
fn save_project_as(dst: String, json: String, files: HashMap<String, String>) -> Result<(), String> {
    let root = PathBuf::from(&dst);
    fs::create_dir_all(root.join("images")).map_err(|e| e.to_string())?;
    for (rel, data_url) in &files {
        let Some((_, b64)) = data_url.split_once(',') else {
            return Err(format!("{rel}: not a data URL"));
        };
        let bytes = BASE64.decode(b64).map_err(|e| e.to_string())?;
        fs::write(safe_join(&root, rel)?, bytes).map_err(|e| e.to_string())?;
    }
    let tmp = root.join("manifest.json.tmp");
    fs::write(&tmp, json).map_err(|e| e.to_string())?;
    fs::rename(&tmp, root.join("manifest.json")).map_err(|e| e.to_string())?;
    Ok(())
}

fn main() {
    tauri::Builder::default()
        // A second launch belongs to the already-open shell: restore and focus
        // its main window instead of creating a second editor process/window.
        .plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
            if let Some(win) = app.get_webview_window("main") {
                let _ = win.unminimize();
                let _ = win.show();
                let _ = win.set_focus();
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .manage(PickedPaths::default())
        .invoke_handler(tauri::generate_handler![
            pick_project,
            set_window_title,
            pick_save_dir,
            pick_import_files,
            read_bytes_chunk,
            default_projects_dir,
            export_file,
            manifest_stat,
            read_manifest,
            project_stat,
            read_project,
            read_project_file,
            ml_model_path,
            write_manifest,
            write_image,
            write_images,
            copy_image,
            list_project_dir,
            delete_project_path,
            save_project_as,
            cmyk_profile_list,
            cmyk_profile_bytes,
            native_matte
        ])
        .run(tauri::generate_context!())
        .expect("error while running compo editor");
}

/// The two file commands the editor's history snapshots and hygiene dialog
/// ride (the iteration list's 3.10), run as functions over a project folder.
#[cfg(test)]
mod file_commands {
    use super::*;

    fn temp_project() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("compo-shell-{}-{}", std::process::id(),
            std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0)));
        fs::create_dir_all(dir.join("images/nested")).unwrap();
        fs::create_dir_all(dir.join("snapshots/s1/files")).unwrap();
        fs::write(dir.join("manifest.json"), b"{}").unwrap();
        fs::write(dir.join("images/a.png"), b"a").unwrap();
        fs::write(dir.join("images/nested/b.png"), b"b").unwrap();
        fs::write(dir.join("snapshots/s1/snapshot.json"), b"{}").unwrap();
        dir
    }

    fn text(p: &Path) -> String {
        p.to_string_lossy().into_owned()
    }

    #[test]
    fn lists_the_entries_of_a_folder_by_name() {
        let p = temp_project();
        assert_eq!(list_project_dir(text(&p), String::new()).unwrap(), vec!["images", "manifest.json", "snapshots"]);
        // the folder the editor lists for the history snapshots
        assert_eq!(list_project_dir(text(&p), "snapshots".into()).unwrap(), vec!["s1"]);
        assert_eq!(list_project_dir(text(&p), "images".into()).unwrap(), vec!["a.png", "nested"]);
        // a folder that is not there is an answer, not an empty list
        assert!(list_project_dir(text(&p), "nope".into()).is_err());
        fs::remove_dir_all(&p).unwrap();
    }

    #[test]
    fn deletes_a_file_and_a_folder_inside_the_project() {
        let p = temp_project();
        delete_project_path(text(&p), "images/a.png".into()).unwrap();
        assert!(!p.join("images/a.png").exists() && p.join("images/nested/b.png").exists(), "the file, and only it");
        delete_project_path(text(&p), "snapshots/s1".into()).unwrap();
        assert!(!p.join("snapshots/s1").exists() && p.join("snapshots").exists(), "the snapshot's folder, not snapshots/");
        // what is not there is not an error
        delete_project_path(text(&p), "images/a.png".into()).unwrap();
        fs::remove_dir_all(&p).unwrap();
    }

    #[test]
    fn refuses_the_manifest_and_anything_that_climbs_out() {
        let p = temp_project();
        for rel in ["manifest.json", "./manifest.json", ".\\manifest.json"] {
            assert!(delete_project_path(text(&p), rel.into()).unwrap_err().contains("refusing"), "{rel} is the manifest");
        }
        // ("" is the project root for the listing, and lists it)
        for rel in ["../x", "a/../../x", "/Windows/win.ini", "\\Windows\\win.ini", "C:/Windows/win.ini"] {
            assert!(delete_project_path(text(&p), rel.into()).is_err(), "{rel} climbs out");
            assert!(list_project_dir(text(&p), rel.into()).is_err(), "{rel} climbs out");
        }
        assert!(delete_project_path(text(&p), String::new()).is_err(), "an empty path is nothing to delete");
        assert!(p.join("manifest.json").exists());
        fs::remove_dir_all(&p).unwrap();
    }
}

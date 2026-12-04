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

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct McpClientStatus {
    detected: bool,
    connected: bool,
    config_path: String,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct McpClients {
    codex: McpClientStatus,
    claude_desktop: McpClientStatus,
    cursor: McpClientStatus,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct McpHostInfo {
    enabled: bool,
    agent_dir: String,
    default_agent_dir: String,
    config_path: String,
    binary_path: String,
    is_native: bool,
    clients: McpClients,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct McpConnectResult {
    ok: bool,
    message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    backup_path: Option<String>,
}

fn user_home_dir() -> PathBuf {
    if let Ok(h) = std::env::var("COMPO_HOME_DIR") {
        if !h.is_empty() { return PathBuf::from(h); }
    }
    #[cfg(windows)]
    {
        if let Ok(h) = std::env::var("USERPROFILE") {
            if !h.is_empty() { return PathBuf::from(h); }
        }
    }
    if let Ok(h) = std::env::var("HOME") {
        if !h.is_empty() { return PathBuf::from(h); }
    }
    std::env::temp_dir()
}

fn mcp_config_dir() -> PathBuf {
    if let Ok(d) = std::env::var("COMPO_CONFIG_DIR") {
        if !d.is_empty() { return PathBuf::from(d); }
    }
    #[cfg(windows)]
    {
        if let Ok(a) = std::env::var("APPDATA") {
            if !a.is_empty() { return PathBuf::from(a); }
        }
        user_home_dir().join("AppData").join("Roaming")
    }
    #[cfg(target_os = "macos")]
    {
        user_home_dir().join("Library").join("Application Support")
    }
    #[cfg(all(not(windows), not(target_os = "macos")))]
    {
        if let Ok(x) = std::env::var("XDG_CONFIG_HOME") {
            if !x.is_empty() { return PathBuf::from(x); }
        }
        user_home_dir().join(".config")
    }
}

fn mcp_settings_path() -> PathBuf {
    mcp_config_dir().join("compo").join("mcp-settings.json")
}

fn default_agent_dir_path(app: Option<&AppHandle>) -> PathBuf {
    if let Ok(d) = std::env::var("COMPO_AGENT_DIR") {
        if !d.is_empty() { return PathBuf::from(d); }
    }
    if let Some(a) = app {
        if let Ok(docs) = a.path().document_dir() {
            return docs.join("compo").join("Agents");
        }
    }
    user_home_dir().join("Documents").join("compo").join("Agents")
}

fn read_mcp_settings_file() -> (bool, String) {
    let p = mcp_settings_path();
    let Ok(raw) = fs::read_to_string(&p) else {
        return (true, String::new());
    };
    let Ok(v) = serde_json::from_str::<serde_json::Value>(&raw) else {
        return (true, String::new());
    };
    let enabled = v.get("enabled").and_then(|b| b.as_bool()).unwrap_or(true);
    let agent_dir = v.get("agentDir").and_then(|s| s.as_str()).unwrap_or("").trim().to_string();
    (enabled, agent_dir)
}

fn write_mcp_settings_file(enabled: bool, agent_dir: &str) -> Result<(), String> {
    let p = mcp_settings_path();
    if let Some(parent) = p.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let tmp = p.with_extension("json.tmp");
    let body = serde_json::to_string_pretty(&serde_json::json!({
        "enabled": enabled,
        "agentDir": agent_dir.trim(),
    }))
    .map_err(|e| e.to_string())?;
    fs::write(&tmp, format!("{body}\n")).map_err(|e| e.to_string())?;
    fs::rename(&tmp, &p).map_err(|e| e.to_string())?;
    Ok(())
}

fn client_config_path(client: &str) -> Result<PathBuf, String> {
    let home = user_home_dir();
    match client {
        "codex" => Ok(home.join(".codex").join("config.toml")),
        "claudeDesktop" => {
            #[cfg(windows)]
            {
                let appdata = std::env::var("COMPO_CONFIG_DIR")
                    .or_else(|_| std::env::var("APPDATA"))
                    .map(PathBuf::from)
                    .unwrap_or_else(|_| home.join("AppData").join("Roaming"));
                Ok(appdata.join("Claude").join("claude_desktop_config.json"))
            }
            #[cfg(target_os = "macos")]
            {
                Ok(home.join("Library").join("Application Support").join("Claude").join("claude_desktop_config.json"))
            }
            #[cfg(all(not(windows), not(target_os = "macos")))]
            {
                let cfg = std::env::var("XDG_CONFIG_HOME")
                    .map(PathBuf::from)
                    .unwrap_or_else(|_| home.join(".config"));
                Ok(cfg.join("Claude").join("claude_desktop_config.json"))
            }
        }
        "cursor" => Ok(home.join(".cursor").join("mcp.json")),
        other => Err(format!("unknown client: {other}")),
    }
}

fn toml_escape(s: &str) -> String {
    s.replace('\\', "\\\\").replace('"', "\\\"")
}

fn has_codex_compo(text: &str) -> bool {
    text.lines().any(|l| l.trim() == "[mcp_servers.compo]")
}

fn merge_codex_toml(existing: &str, cmd: Option<(&str, &[&str])>) -> String {
    let mut kept: Vec<&str> = Vec::new();
    let mut skipping = false;
    for line in existing.lines() {
        let trimmed = line.trim();
        if trimmed.starts_with('[') && trimmed.ends_with(']') {
            skipping = trimmed == "[mcp_servers.compo]";
        }
        if !skipping {
            kept.push(line);
        }
    }
    while kept.last().is_some_and(|l| l.trim().is_empty()) {
        kept.pop();
    }
    let stripped = kept.join("\n");
    let Some((command, args)) = cmd else {
        return if stripped.is_empty() { String::new() } else { format!("{stripped}\n") };
    };
    let args_toml = args
        .iter()
        .map(|a| format!("\"{}\"", toml_escape(a)))
        .collect::<Vec<_>>()
        .join(", ");
    let block = format!(
        "[mcp_servers.compo]\ncommand = \"{}\"\nargs = [{args_toml}]\n",
        toml_escape(command)
    );
    if stripped.is_empty() {
        block
    } else {
        format!("{stripped}\n\n{block}")
    }
}

fn has_json_compo(text: &str) -> bool {
    serde_json::from_str::<serde_json::Value>(text)
        .ok()
        .and_then(|v| v.pointer("/mcpServers/compo").cloned())
        .is_some()
}

fn merge_json_mcp_servers(existing: &str, cmd: Option<(&str, &[&str])>) -> Result<String, String> {
    let trimmed = existing.trim();
    let mut root = if trimmed.is_empty() {
        serde_json::Map::new()
    } else {
        match serde_json::from_str::<serde_json::Value>(trimmed).map_err(|e| e.to_string())? {
            serde_json::Value::Object(m) => m,
            _ => return Err("config root must be a JSON object".into()),
        }
    };
    let mut servers = match root.get("mcpServers") {
        Some(serde_json::Value::Object(m)) => m.clone(),
        _ => serde_json::Map::new(),
    };
    match cmd {
        Some((command, args)) => {
            servers.insert(
                "compo".into(),
                serde_json::json!({ "command": command, "args": args }),
            );
            root.insert("mcpServers".into(), serde_json::Value::Object(servers));
        }
        None => {
            servers.remove("compo");
            if servers.is_empty() {
                root.remove("mcpServers");
            } else {
                root.insert("mcpServers".into(), serde_json::Value::Object(servers));
            }
        }
    }
    let out = serde_json::to_string_pretty(&serde_json::Value::Object(root)).map_err(|e| e.to_string())?;
    Ok(format!("{out}\n"))
}

fn inspect_client(client: &str) -> McpClientStatus {
    let Ok(p) = client_config_path(client) else {
        return McpClientStatus { detected: false, connected: false, config_path: String::new() };
    };
    let detected = p.exists() || p.parent().is_some_and(|d| d.exists());
    let connected = if p.exists() {
        fs::read_to_string(&p)
            .map(|raw| if client == "codex" { has_codex_compo(&raw) } else { has_json_compo(&raw) })
            .unwrap_or(false)
    } else {
        false
    };
    McpClientStatus { detected, connected, config_path: p.to_string_lossy().into_owned() }
}

fn build_mcp_host_info(app: &AppHandle) -> McpHostInfo {
    let (enabled, custom) = read_mcp_settings_file();
    let def = default_agent_dir_path(Some(app));
    let agent_dir = if custom.is_empty() { def.to_string_lossy().into_owned() } else { custom };
    let sidecar = sidecar_path(app);
    let is_native = sidecar.is_some();
    let binary_path = sidecar
        .map(|p| p.to_string_lossy().into_owned())
        .unwrap_or_else(|| "compo-rs".into());
    McpHostInfo {
        enabled,
        agent_dir,
        default_agent_dir: def.to_string_lossy().into_owned(),
        config_path: mcp_settings_path().to_string_lossy().into_owned(),
        binary_path,
        is_native,
        clients: McpClients {
            codex: inspect_client("codex"),
            claude_desktop: inspect_client("claudeDesktop"),
            cursor: inspect_client("cursor"),
        },
    }
}

#[tauri::command]
fn mcp_host_info(app: AppHandle) -> McpHostInfo {
    build_mcp_host_info(&app)
}

#[tauri::command]
fn set_mcp_settings(app: AppHandle, enabled: Option<bool>, agent_dir: Option<String>) -> Result<McpHostInfo, String> {
    let (cur_enabled, cur_dir) = read_mcp_settings_file();
    let next_enabled = enabled.unwrap_or(cur_enabled);
    let next_dir = agent_dir.unwrap_or(cur_dir);
    write_mcp_settings_file(next_enabled, &next_dir)?;
    Ok(build_mcp_host_info(&app))
}

#[tauri::command]
async fn pick_agent_dir(app: AppHandle) -> Option<String> {
    tauri::async_runtime::spawn_blocking(move || {
        app.dialog()
            .file()
            .set_title("选择 Agent 共享工作目录")
            .blocking_pick_folder()
            .and_then(|p| p.as_path().map(|p| p.to_string_lossy().to_string()))
    })
    .await
    .unwrap_or(None)
}

/// Whether a disconnect result holds nothing (`isEmptiedConfig` in
/// `src/mcp-settings.ts`): an empty TOML body, or a JSON object with no
/// keys. Anything else is a config the user still has settings in, and one
/// that does not parse is never treated as empty.
fn is_emptied_config(client: &str, text: &str) -> bool {
    if client == "codex" {
        return text.trim().is_empty();
    }
    match serde_json::from_str::<serde_json::Value>(text) {
        Ok(serde_json::Value::Object(m)) => m.is_empty(),
        _ => false,
    }
}

/// The file work of `connect_mcp_client`: `config_path` gains or loses the
/// compo server, surgically. A function of paths rather than of the app
/// handle, so a test drives it on a scratch folder (the shape of
/// `connectMcpClient` in `src/mcp-settings.ts`).
fn write_client_mcp_config(
    client: &str,
    connect: bool,
    config_path: &Path,
    binary_path: &str,
) -> Result<McpConnectResult, String> {
    let mut existing = String::new();
    let mut backup_path: Option<String> = None;
    if config_path.exists() {
        existing = fs::read_to_string(config_path).map_err(|e| e.to_string())?;
        let bak = PathBuf::from(format!("{}.compo.bak", config_path.to_string_lossy()));
        if !bak.exists() {
            fs::copy(config_path, &bak).map_err(|e| e.to_string())?;
        }
        backup_path = Some(bak.to_string_lossy().into_owned());
    } else if !connect {
        return Ok(McpConnectResult { ok: true, message: "未找到配置文件，无需断开。".into(), backup_path: None });
    } else if let Some(parent) = config_path.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let cmd = if connect { Some((binary_path, &["mcp"][..])) } else { None };
    let updated = if client == "codex" {
        merge_codex_toml(&existing, cmd)
    } else {
        merge_json_mcp_servers(&existing, cmd)?
    };
    // A disconnect that leaves nothing (the file was created by a first-time
    // connect and held only compo) removes the file rather than leaving an
    // empty one behind: a 0-byte config.toml, or a `{}` a client reads as a
    // valid-but-empty config. The backup existed to undo the connect and has
    // no purpose once the file is gone, so it goes too.
    if !connect && is_emptied_config(&client, &updated) {
        let _ = fs::remove_file(&config_path);
        let _ = fs::remove_file(format!("{}.compo.bak", config_path.to_string_lossy()));
        return Ok(McpConnectResult {
            ok: true,
            message: format!("已移除 {}（其中只剩 compo，断开后不再保留空文件）。", config_path.display()),
            backup_path: None,
        });
    }
    let tmp = PathBuf::from(format!("{}.compo.tmp", config_path.to_string_lossy()));
    fs::write(&tmp, updated).map_err(|e| e.to_string())?;
    fs::rename(&tmp, &config_path).map_err(|e| e.to_string())?;
    let message = if connect {
        format!("已写入 {}（重启对应 AI 客户端后生效）。", config_path.display())
    } else {
        format!("已从 {} 移除 compo MCP。", config_path.display())
    };
    Ok(McpConnectResult { ok: true, message, backup_path })
}

#[tauri::command]
fn connect_mcp_client(app: AppHandle, client: String, connect: bool) -> Result<McpConnectResult, String> {
    let config_path = client_config_path(&client)?;
    let binary_path = sidecar_path(&app)
        .map(|p| p.to_string_lossy().into_owned())
        .unwrap_or_else(|| "compo-rs".into());
    write_client_mcp_config(&client, connect, &config_path, &binary_path)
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
            native_matte,
            mcp_host_info,
            set_mcp_settings,
            pick_agent_dir,
            connect_mcp_client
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

    #[test]
    fn mcp_toml_and_json_merge_preserve_other_servers() {
        let initial_toml = "model = \"o3\"\n\n[mcp_servers.other]\ncommand = \"other\"\n";
        let added = merge_codex_toml(initial_toml, Some(("C:\\app\\compo-rs.exe", &["mcp"])));
        assert!(has_codex_compo(&added));
        assert!(added.contains("[mcp_servers.other]"));
        assert!(added.contains("C:\\\\app\\\\compo-rs.exe"));
        let removed = merge_codex_toml(&added, None);
        assert!(!has_codex_compo(&removed));
        assert!(removed.contains("[mcp_servers.other]"));

        let initial_json = r#"{"theme":"dark","mcpServers":{"keep":{"command":"k","args":[]}}}"#;
        let added_j = merge_json_mcp_servers(initial_json, Some(("compo-rs", &["mcp"]))).unwrap();
        assert!(has_json_compo(&added_j));
        assert!(added_j.contains("\"keep\""));
        assert!(added_j.contains("\"theme\""));
        let removed_j = merge_json_mcp_servers(&added_j, None).unwrap();
        assert!(!has_json_compo(&removed_j));
        assert!(removed_j.contains("\"keep\""));
    }

    #[test]
    fn an_emptied_disconnect_result_is_recognised_and_nothing_else_is() {
        // what a first-time connect then disconnect produces: nothing left
        assert!(is_emptied_config("codex", ""), "an empty TOML body");
        assert!(is_emptied_config("codex", "  \n"), "whitespace only");
        assert!(is_emptied_config("cursor", "{}\n"), "the {{}} merge_json_mcp_servers writes for an empty root");
        assert!(is_emptied_config("claudeDesktop", "{}"), "…without the newline");

        // a config the user still has settings in is never "empty"
        assert!(!is_emptied_config("codex", "model = \"o3\"\n"));
        assert!(!is_emptied_config("codex", "[mcp_servers.other]\ncommand = \"other\"\n"));
        assert!(!is_emptied_config("cursor", "{\"mcpServers\":{\"keep\":{\"command\":\"k\"}}}\n"));
        assert!(!is_emptied_config("cursor", "{\"theme\":\"dark\"}\n"));
        // and neither is anything that does not parse
        assert!(!is_emptied_config("cursor", "not json"));
        assert!(!is_emptied_config("cursor", "[]"), "an array is not an empty object");
        assert!(!is_emptied_config("cursor", "null"));
        assert!(!is_emptied_config("cursor", ""), "empty text is not a JSON object");
    }

    #[test]
    fn connect_then_disconnect_on_an_absent_config_yields_an_emptied_result() {
        // the exact sequence connect_mcp_client runs when the client has no
        // config yet: start from "" (file absent), connect, disconnect
        let stripped_t = merge_codex_toml("", Some(("compo-rs", &["mcp"])));
        assert!(has_codex_compo(&stripped_t));
        let after_t = merge_codex_toml(&stripped_t, None);
        assert!(is_emptied_config("codex", &after_t), "so connect_mcp_client takes the remove-file branch");

        let added_j = merge_json_mcp_servers("", Some(("compo-rs", &["mcp"]))).unwrap();
        assert!(has_json_compo(&added_j));
        let after_j = merge_json_mcp_servers(&added_j, None).unwrap();
        assert!(is_emptied_config("cursor", &after_j), "…and likewise for the JSON clients");

        // whereas with the user's own settings present it does not
        let real = "model = \"o3\"\n";
        let real_added = merge_codex_toml(real, Some(("compo-rs", &["mcp"])));
        let real_after = merge_codex_toml(&real_added, None);
        assert!(!is_emptied_config("codex", &real_after), "a real config keeps its file");
        assert_eq!(real_after.trim_end(), real.trim_end(), "and its content comes back as it was");
    }

    fn temp_mcp_root() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("compo-shell-mcp-{}-{}", std::process::id(),
            std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0)));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn a_first_time_connect_then_disconnect_leaves_no_empty_config_file_behind() {
        let root = temp_mcp_root();
        for (client, rel) in [("codex", "codex/config.toml"), ("claudeDesktop", "claude/claude_desktop_config.json"), ("cursor", "cursor/mcp.json")] {
            let path = root.join(rel);
            // a disconnect on a config that was never there creates nothing
            let r = write_client_mcp_config(client, false, &path, "compo-rs").unwrap();
            assert!(r.message.contains("未找到配置文件"), "{}: {}", client, r.message);
            assert!(!path.exists(), "{}: nothing was written", client);
            // the first-time connect creates the file, with nothing to back up
            let r = write_client_mcp_config(client, true, &path, "compo-rs").unwrap();
            assert!(r.backup_path.is_none(), "{}: no file, no backup", client);
            let written = fs::read_to_string(&path).unwrap();
            assert!(if client == "codex" { has_codex_compo(&written) } else { has_json_compo(&written) }, "{}: compo is in it", client);
            // and the disconnect takes the file away rather than emptying it:
            // the folder is where the backup and the temp file would be too
            let r = write_client_mcp_config(client, false, &path, "compo-rs").unwrap();
            assert!(r.message.starts_with("已移除"), "{}: {}", client, r.message);
            assert!(r.backup_path.is_none(), "{}: the backup went with the file", client);
            let left: Vec<String> = fs::read_dir(path.parent().unwrap()).unwrap()
                .map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).collect();
            assert!(left.is_empty(), "{}: the folder still holds {left:?}", client);
        }
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn a_disconnect_keeps_a_config_the_user_has_other_settings_in() {
        let root = temp_mcp_root();
        let json = root.join("cursor/mcp.json");
        let own_json = "{\n  \"theme\": \"dark\",\n  \"mcpServers\": {\n    \"keep\": {\n      \"command\": \"k\",\n      \"args\": []\n    }\n  }\n}\n";
        fs::create_dir_all(json.parent().unwrap()).unwrap();
        fs::write(&json, own_json).unwrap();
        let bak = PathBuf::from(format!("{}.compo.bak", json.to_string_lossy()));
        let r = write_client_mcp_config("cursor", true, &json, "compo-rs").unwrap();
        assert!(has_json_compo(&fs::read_to_string(&json).unwrap()));
        assert_eq!(r.backup_path.as_deref(), Some(text(&bak).as_str()), "the first edit leaves a way back");
        let r = write_client_mcp_config("cursor", false, &json, "compo-rs").unwrap();
        assert!(r.message.starts_with("已从"), "{}", r.message);
        let after_json = fs::read_to_string(&json).unwrap();
        assert!(!has_json_compo(&after_json) && after_json.contains("\"keep\"") && after_json.contains("\"theme\""));
        assert_eq!(fs::read_to_string(&bak).unwrap(), own_json, "the backup is the file as it was");

        let toml = root.join("codex/config.toml");
        fs::create_dir_all(toml.parent().unwrap()).unwrap();
        fs::write(&toml, "model = \"o3\"\n\n[mcp_servers.other]\ncommand = \"other\"\n").unwrap();
        write_client_mcp_config("codex", true, &toml, "compo-rs").unwrap();
        let r = write_client_mcp_config("codex", false, &toml, "compo-rs").unwrap();
        assert!(r.message.starts_with("已从"), "{}", r.message);
        let after_toml = fs::read_to_string(&toml).unwrap();
        assert!(!has_codex_compo(&after_toml) && after_toml.contains("model = \"o3\"") && after_toml.contains("[mcp_servers.other]"));
        fs::remove_dir_all(&root).unwrap();
    }
}

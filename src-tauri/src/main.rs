// compo GUI — a thin native shell around the watch server.
// The engine stays TypeScript (one renderer for CLI/MCP/GUI); this process
// only spawns `npx tsx src/cli.ts watch <dir> --port 0`, reads the URL it
// prints, navigates the window there, and kills it on exit.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use tauri::{Manager, Url};

#[cfg(windows)]
use std::os::windows::process::CommandExt;

#[cfg(windows)]
const NPX: &str = "npx.cmd";
#[cfg(not(windows))]
const NPX: &str = "npx";

struct Engine(std::sync::Mutex<Child>);

fn repo_root() -> PathBuf {
    let cwd = std::env::current_dir().unwrap_or_default();
    if cwd.join("src").join("cli.ts").is_file() {
        return cwd;
    }
    // where cargo compiled from — dev machines keep working after `tauri build`
    PathBuf::from(concat!(env!("CARGO_MANIFEST_DIR"), "/.."))
}

fn engine_command(root: &Path, project: &str) -> Command {
    let mut c = Command::new(NPX);
    c.args(["tsx", "src/cli.ts", "watch", project, "--port", "0"])
        .current_dir(root)
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    #[cfg(windows)]
    c.creation_flags(0x0800_0000); // CREATE_NO_WINDOW — the webview is the UI
    c
}

fn spawn_engine(root: &Path, project: &str) -> Option<(Child, Url)> {
    let project_dir = root.join(project);
    let mut child = engine_command(root, &project_dir.to_string_lossy()).spawn().ok()?;
    let stdout = child.stdout.take()?;
    for line in BufReader::new(stdout).lines() {
        let Ok(line) = line else { break };
        // the engine announces itself as: … live view at http://127.0.0.1:<port> …
        if let Some((_, rest)) = line.split_once("http://") {
            let host = rest.split_whitespace().next().unwrap_or_default();
            if let Ok(url) = format!("http://{host}").parse::<Url>() {
                return Some((child, url));
            }
        }
    }
    let _ = child.kill();
    None
}

fn main() {
    tauri::Builder::default()
        .setup(|app| {
            let root = repo_root();
            let project = std::env::args()
                .nth(1)
                .or_else(|| std::env::var("COMPO_PROJECT").ok())
                .unwrap_or_else(|| "demo/sunset.compo".to_string());
            let window = app.get_webview_window("main").expect("main window configured");
            match spawn_engine(&root, &project) {
                Some((child, url)) => {
                    println!("compo gui — engine at {url} (project: {project})");
                    app.manage(Engine(std::sync::Mutex::new(child)));
                    let _ = window.navigate(url);
                }
                None => {
                    let _ = window.eval(
                        "document.body.innerText = 'engine failed to start — is Node/npx on PATH?'",
                    );
                }
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while running compo gui")
        .run(|app, event| {
            if let tauri::RunEvent::Exit = event {
                if let Some(engine) = app.try_state::<Engine>() {
                    if let Ok(mut child) = engine.0.lock() {
                        let _ = child.kill();
                        let _ = child.wait();
                    }
                }
            }
        });
}

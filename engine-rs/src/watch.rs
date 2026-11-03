//! watch — the live view (src/watch.ts port): file-watch a project and
//! serve the render to the browser; the audience is a human watching an
//! agent edit in real time. SSE pushes a change event whenever
//! manifest.json or images/ change (150 ms debounce; ops batches rewrite
//! several files at once). Invalid mid-edit states surface the validation
//! issue list while the last good render stays up.

use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

const PAGE: &str = r#"<!doctype html>
<html><head><meta charset="utf-8"><link rel="icon" href="data:,"/><title>compo — live</title><style>
  body{margin:0;background:#111;color:#ddd;font:13px/1.4 system-ui,sans-serif;display:flex;flex-direction:column;height:100vh}
  header{display:flex;gap:16px;padding:6px 12px;background:#000;border-bottom:1px solid #333;align-items:baseline}
  .stage{flex:1;display:grid;place-items:center;background:repeating-conic-gradient(#222 0 25%,#181818 0 50%) 0 0/24px 24px;overflow:auto}
  img{max-width:100%;max-height:100%;image-rendering:pixelated}
  .err{white-space:pre-wrap;color:#f88;font:12px/1.4 ui-monospace,monospace;max-height:40vh;overflow:auto;padding:8px 12px;background:#201010;display:none}
  #status.err-on{color:#f88}
</style></head><body>
<header><b>compo live</b><span id="status">rendering…</span><span id="layers"></span></header>
<div class="err" id="err"></div>
<div class="stage"><img id="view" alt="render"/></div>
<script>
const $ = (id) => document.getElementById(id);
const es = new EventSource('/events');
es.addEventListener('change', (e) => {
  const d = JSON.parse(e.data);
  const status = $('status');
  status.textContent = d.error ? 'invalid' : d.renderMs + ' ms';
  status.classList.toggle('err-on', !!d.error);
  $('layers').textContent = d.error ? '' : d.layers + ' layers';
  const err = $('err');
  if (d.error) { err.style.display = 'block'; err.textContent = d.error; }
  else { err.style.display = 'none'; $('view').src = '/render?v=' + d.version; }
});
</script></body></html>"#;

struct WatchState {
    png: Vec<u8>,
    version: u64,
    render_ms: f64,
    layers: usize,
    error: Option<String>,
}

struct Watcher {
    state: Arc<Mutex<WatchState>>,
    dir: std::path::PathBuf,
}

impl Watcher {
    /// The watched tree's fingerprint: manifest mtime + every image file's
    /// (name, mtime). Polling — the debounce folds ops-batch storms.
    fn fingerprint(&self) -> u64 {
        let mut acc: u64 = 1469598103934665603;
        let mut paths: Vec<std::path::PathBuf> = vec![self.dir.join("manifest.json")];
        let images = self.dir.join("images");
        if let Ok(entries) = std::fs::read_dir(&images) {
            let mut kids: Vec<_> = entries.flatten().map(|e| e.path()).collect();
            kids.sort();
            paths.extend(kids);
        }
        for p in &paths {
            let meta = std::fs::metadata(p);
            let m = meta.and_then(|m| m.modified()).ok();
            let t = m.map(|t| t.duration_since(UNIX_EPOCH).map(|d| d.as_nanos() as u64).unwrap_or(0)).unwrap_or(0);
            acc = acc.wrapping_mul(1099511628211).wrapping_add(t);
            for b in p.to_string_lossy().bytes() {
                acc = acc.wrapping_mul(1099511628211).wrapping_add(b as u64);
            }
        }
        acc
    }

    fn render_once(&self) {
        let t0 = now_ms();
        let mpath = self.dir.join("manifest.json");
        let outcome: Result<(usize, Vec<u8>), String> = (|| {
            let raw = std::fs::read(&mpath).map_err(|e| e.to_string())?;
            let v: serde_json::Value = serde_json::from_slice(&raw).map_err(|e| e.to_string())?;
            // validate first: mid-edit states surface the full issue list
            let mut issues = Vec::new();
            crate::validate::validate_into(&self.dir, &v, &mut issues);
            if !issues.is_empty() {
                return Err(issues.join("\n"));
            }
            let m: crate::Manifest = serde_json::from_slice(&raw).map_err(|e| e.to_string())?;
            let (w, h, px) = crate::render_project_manifest_pub(&m, &self.dir);
            let mut png: Vec<u8> = Vec::new();
            {
                let mut enc = png::Encoder::new(&mut png, w, h);
                enc.set_color(png::ColorType::Rgba);
                enc.set_depth(png::BitDepth::Eight);
                let mut writer = enc.write_header().map_err(|e| e.to_string())?;
                writer.write_image_data(&px).map_err(|e| e.to_string())?;
            }
            Ok((m.layers.len(), png))
        })();
        let mut st = self.state.lock().unwrap();
        match outcome {
            Ok((layers, png)) => {
                st.png = png;
                st.layers = layers;
                st.error = None;
            }
            Err(e) => {
                // mid-edit states are expected — keep the last good render
                st.error = Some(e);
            }
        }
        st.render_ms = now_ms() - t0;
        st.version += 1;
    }
}

fn now_ms() -> f64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs_f64() * 1000.0).unwrap_or(0.0)
}

fn http_response(status: &str, content_type: &str, body: &[u8]) -> Vec<u8> {
    let mut out = format!("HTTP/1.1 {status}\r\ncontent-type: {content_type}\r\ncontent-length: {}\r\nconnection: close\r\n\r\n", body.len()).into_bytes();
    out.extend_from_slice(body);
    out
}

fn handle(mut stream: TcpStream, watcher: &Watcher) {
    let mut buf = [0u8; 4096];
    let _ = stream.read(&mut buf);
    let req = String::from_utf8_lossy(&buf);
    let url = req.split_whitespace().nth(1).unwrap_or("/").split('?').next().unwrap_or("/").to_string();
    match url.as_str() {
        "/" => {
            let _ = stream.write_all(&http_response("200 OK", "text/html; charset=utf-8", PAGE.as_bytes()));
        }
        "/render" => {
            let st = watcher.state.lock().unwrap();
            if st.png.is_empty() {
                let _ = stream.write_all(&http_response("503 Service Unavailable", "text/plain", b"not rendered yet"));
            } else {
                let _ = stream.write_all(&http_response("200 OK", "image/png", &st.png));
            }
        }
        "/manifest" => {
            match std::fs::read_to_string(watcher.dir.join("manifest.json")) {
                Ok(raw) => {
                    let _ = stream.write_all(&http_response("200 OK", "application/json", raw.as_bytes()));
                }
                Err(e) => {
                    let _ = stream.write_all(&http_response("422 Unprocessable Entity", "text/plain; charset=utf-8", e.to_string().as_bytes()));
                }
            }
        }
        "/events" => {
            let _ = stream.write_all(b"HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\ncache-control: no-cache\r\nconnection: keep-alive\r\n\r\n");
            let _ = stream.write_all(b": connected\n\n");
            // a freshly opened page gets the current state immediately, then
            // every version bump (poll — the connection holds the thread)
            let mut last = 0u64;
            loop {
                let (version, payload) = {
                    let st = watcher.state.lock().unwrap();
                    let payload = format!(
                        "event: change\ndata: {}\n\n",
                        serde_json::json!({
                            "version": st.version,
                            "renderMs": (st.render_ms * 10.0).round() / 10.0,
                            "layers": st.layers,
                            "error": st.error,
                        })
                    );
                    (st.version, payload)
                };
                if version != last || last == 0 {
                    if stream.write_all(payload.as_bytes()).is_err() {
                        return;
                    }
                    let _ = stream.flush();
                    last = version;
                }
                std::thread::sleep(std::time::Duration::from_millis(150));
            }
        }
        _ => {
            let _ = stream.write_all(&http_response("404 Not Found", "text/plain", b"not found"));
        }
    }
}

/// Starts the live view (blocking — the CLI runs until Ctrl+C).
pub fn start_watch(dir: &std::path::Path, port: u16) {
    let watcher = Arc::new(Watcher {
        state: Arc::new(Mutex::new(WatchState { png: Vec::new(), version: 0, render_ms: 0.0, layers: 0, error: None })),
        dir: dir.to_path_buf(),
    });
    watcher.render_once();
    {
        let w = watcher.clone();
        std::thread::spawn(move || {
            let mut last_fp = w.fingerprint();
            let mut last_at = now_ms();
            loop {
                std::thread::sleep(std::time::Duration::from_millis(100));
                let fp = w.fingerprint();
                if fp != last_fp {
                    last_fp = fp;
                    last_at = now_ms();
                } else if last_at > 0.0 && now_ms() - last_at >= 150.0 {
                    // debounced: a change settled for 150 ms triggers one render
                    last_at = 0.0;
                    w.render_once();
                }
            }
        });
    }
    let listener = TcpListener::bind(("127.0.0.1", port)).unwrap_or_else(|e| crate::fail(&format!("watch: {e}")));
    let addr = listener.local_addr().map(|a| a.to_string()).unwrap_or_default();
    println!("compo watch — live view at http://{addr} (Ctrl+C to stop)");
    for stream in listener.incoming() {
        if let Ok(s) = stream {
            let w = watcher.clone();
            std::thread::spawn(move || handle(s, &w));
        }
    }
}

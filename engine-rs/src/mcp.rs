//! mcp — the compo MCP server in Rust (src/mcp.ts port). Same tools, same
//! timeout-idempotency ledger, stdio JSON-RPC. Mutating tools route through
//! the same apply_command the CLI uses; render/probe through render_project.

use crate::fail;
use serde_json::{json, Value};
use std::collections::VecDeque;
use std::io::{BufRead, Write};
use std::path::{Path, PathBuf};

/// The timeout-idempotency ledger (the control-protocol lesson): a mutating
/// call that outlives the client's timeout may still have run — re-sending
/// with the same opId replays the recorded outcome instead of executing again.
struct Ledger {
    ops: VecDeque<(String, String, &'static str, String, u64)>, // opId, tool, state, summary, at
}
impl Ledger {
    fn new() -> Self {
        Ledger { ops: VecDeque::new() }
    }
    fn get(&self, op_id: &str) -> Option<&(String, String, &'static str, String, u64)> {
        self.ops.iter().find(|(id, ..)| id == op_id)
    }
    fn record(&mut self, op_id: &str, tool: &str, state: &'static str, summary: &str) {
        if self.ops.len() >= 256 {
            self.ops.pop_front();
        }
        self.ops.push_back((
            op_id.to_string(),
            tool.to_string(),
            state,
            summary.to_string(),
            std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0),
        ));
    }
}

fn iso(ms: u64) -> String {
    // RFC3331 UTC from epoch ms (no external chrono; the ledger only needs
    // second precision for the human reply)
    let secs = ms / 1000;
    let days = secs / 86400;
    let rem = secs % 86400;
    let (h, m, s) = (rem / 3600, (rem % 3600) / 60, rem % 60);
    // civil-from-days (Howard Hinnant's algorithm)
    let z = days as i64 + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let mth = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = if mth <= 2 { y + 1 } else { y };
    format!("{y:04}-{mth:02}-{d:02}T{h:02}:{m:02}:{s:02}Z")
}

fn text(t: String) -> Value {
    json!({ "content": [{ "type": "text", "text": t }], "isError": false })
}
fn fail_tool(t: String) -> Value {
    json!({ "content": [{ "type": "text", "text": t }], "isError": true })
}

fn schema(props: Value, required: &[&str]) -> Value {
    let mut s = json!({ "type": "object", "properties": props });
    if !required.is_empty() {
        s["required"] = json!(required);
    }
    s
}

fn tools_list() -> Value {
    let tools = vec![
        json!({
            "name": "compo_new",
            "description": "Create an empty compo image project (folder with manifest.json + images/)",
            "inputSchema": schema(json!({
                "projectDir": { "type": "string" },
                "width": { "type": "integer", "minimum": 1, "maximum": 30000, "default": 512 },
                "height": { "type": "integer", "minimum": 1, "maximum": 30000, "default": 512 },
                "opId": { "type": "string", "description": "timeout idempotency: re-sending with the same opId replays the recorded outcome" }
            }), &["projectDir"]),
        }),
        json!({
            "name": "compo_manifest",
            "description": "Read a project manifest: canvas size and the bottom-to-top layer stack with ids/kinds/settings",
            "inputSchema": schema(json!({ "projectDir": { "type": "string" } }), &["projectDir"]),
        }),
        json!({
            "name": "compo_apply",
            "description": "Apply a batch of ops to a project atomically (addLayer/updateLayer/removeLayer/reorderLayer/setMask/clearMask/importImage/replaceImage and the rest of the op surface). Engine re-validates before saving; on failure nothing is written.",
            "inputSchema": schema(json!({
                "projectDir": { "type": "string" },
                "ops": { "type": "array", "items": { "type": "object" } },
                "opId": { "type": "string" }
            }), &["projectDir", "ops"]),
        }),
        json!({
            "name": "compo_cut_subject",
            "description": "ML subject matte (bundled u2net, u2netp fallback, CPU over the SAME onnxruntime.dll): model segmentation + guided-filter refine, installed as the layer mask through the atomic setMask op. model: u2net | u2netp | birefnet_lite.",
            "inputSchema": schema(json!({
                "projectDir": { "type": "string" },
                "layerId": { "type": "string" },
                "model": { "type": "string" },
                "opId": { "type": "string" }
            }), &["projectDir"]),
        }),
        json!({
            "name": "compo_render",
            "description": "Composite the project and write a flattened image (PNG, 8-bit; jpg via --quality). Deep formats (16-bit png/exr/hdr) and CMYK still route to the frozen TS reference (compo-ts) until their native codecs land.",
            "inputSchema": schema(json!({
                "projectDir": { "type": "string" },
                "out": { "type": "string" },
                "quality": { "type": "integer", "minimum": 1, "maximum": 100, "default": 90 },
                "opId": { "type": "string" }
            }), &["projectDir"]),
        }),
        json!({
            "name": "compo_probe",
            "description": "Objective verification without a vision model: exact RGBA at points, region stats (mean/min/max/coverage), optional --subject composition stats. Verify alignment/coverage cheaply.",
            "inputSchema": schema(json!({
                "projectDir": { "type": "string" },
                "points": { "type": "array", "items": { "type": "array", "items": { "type": "number" }, "minItems": 2, "maxItems": 2 } },
                "regions": { "type": "array", "items": { "type": "array", "items": { "type": "number" }, "minItems": 4, "maxItems": 4 } },
                "subject": { "type": "boolean", "default": false },
                "deep": { "type": "boolean", "default": false }
            }), &["projectDir"]),
        }),
        json!({
            "name": "compo_validate",
            "description": "Full project validation: lists every issue at once (path jail, layer fields, masks, animation, adjustment ranges).",
            "inputSchema": schema(json!({ "projectDir": { "type": "string" } }), &["projectDir"]),
        }),
        json!({
            "name": "compo_import_psd",
            "description": "Import a Photoshop PSD/PSB into a compo project (layers, masks, groups, effects, adjustments, text — at the TS engine's 222/258 corpus level).",
            "inputSchema": schema(json!({
                "psdPath": { "type": "string" },
                "projectDir": { "type": "string" },
                "opId": { "type": "string" }
            }), &["psdPath", "projectDir"]),
        }),
        json!({
            "name": "compo_status",
            "description": "Recent MUTATING operations (the timeout-idempotency ledger): check whether a timed-out call ran before re-sending anything.",
            "inputSchema": schema(json!({ "opId": { "type": "string" } }), &[]),
        }),
        json!({
            "name": "compo_agent_folders",
            "description": "Report the local MCP access toggle and the default/configured Agent workspace folder (lazily created on first call).",
            "inputSchema": schema(json!({}), &[]),
        }),
    ];
    json!({ "tools": tools })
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

fn default_agent_dir() -> PathBuf {
    if let Ok(d) = std::env::var("COMPO_AGENT_DIR") {
        if !d.is_empty() { return PathBuf::from(d); }
    }
    user_home_dir().join("Documents").join("compo").join("Agents")
}

fn read_mcp_settings() -> (bool, String) {
    let p = mcp_settings_path();
    let Ok(raw) = std::fs::read_to_string(&p) else {
        return (true, String::new());
    };
    let Ok(v) = serde_json::from_str::<Value>(&raw) else {
        return (true, String::new());
    };
    let enabled = v.get("enabled").and_then(|b| b.as_bool()).unwrap_or(true);
    let agent_dir = v.get("agentDir").and_then(|s| s.as_str()).unwrap_or("").trim().to_string();
    (enabled, agent_dir)
}

fn mcp_gate_error() -> Option<String> {
    let (enabled, _) = read_mcp_settings();
    if enabled {
        None
    } else {
        Some("MCP control is disabled in compo Settings (设置 › AI / MCP) — enable \"允许外部 AI 通过 MCP 控制 compo\" to continue.".into())
    }
}

fn agent_folders_json() -> Value {
    let (enabled, custom) = read_mcp_settings();
    let is_default = custom.is_empty();
    let dir = if is_default { default_agent_dir() } else { PathBuf::from(&custom) };
    let writable = std::fs::create_dir_all(&dir).is_ok() && dir.exists();
    json!({
        "enabled": enabled,
        "agentDir": dir.to_string_lossy(),
        "isDefault": is_default,
        "writable": writable,
        "configPath": mcp_settings_path().to_string_lossy(),
    })
}

fn run_ledgered(ledger: &mut Ledger, args: &Value, tool: &str, run: impl FnOnce() -> String) -> Value {
    let op_id = args.get("opId").and_then(|v| v.as_str()).map(String::from);
    if let Some(id) = &op_id {
        if let Some((_, prior_tool, prior_state, prior_summary, prior_at)) = ledger.get(id) {
            return text(format!(
                "REPLAYED (not re-executed) opId={id} — {prior_tool} {prior_state} at {}\n--- first outcome ---\n{prior_summary}",
                iso(*prior_at),
            ));
        }
    }
    let summary = run();
    let state = if summary.starts_with("FAILED") { "failed" } else { "done" };
    if let Some(id) = &op_id {
        ledger.record(id, tool, state, &summary);
    }
    if state == "failed" {
        fail_tool(summary)
    } else {
        text(summary)
    }
}

fn abs(p: &str) -> PathBuf {
    PathBuf::from(p)
}

fn manifest_json(dir: &Path) -> String {
    let raw = std::fs::read(dir.join("manifest.json")).unwrap_or_else(|e| fail(&format!("{}: {e}", dir.join("manifest.json").display())));
    let v: Value = serde_json::from_slice(&raw).unwrap_or_else(|e| fail(&format!("manifest parse: {e}")));
    serde_json::to_string_pretty(&v).unwrap_or_else(|e| fail(&format!("serialize: {e}")))
}

/// One tools/call dispatch. Returns the tool reply.
fn call_tool(ledger: &mut Ledger, name: &str, args: &Value) -> Value {
    if name != "compo_agent_folders" && name != "compo_status" {
        if let Some(msg) = mcp_gate_error() {
            return fail_tool(msg);
        }
    }
    match name {
        "compo_new" => run_ledgered(ledger, args, "compo_new", || {
            let dir = args.get("projectDir").and_then(|v| v.as_str()).unwrap_or_else(|| fail("compo_new: projectDir required"));
            let w = args.get("width").and_then(|v| v.as_u64()).unwrap_or(512);
            let h = args.get("height").and_then(|v| v.as_u64()).unwrap_or(512);
            let p = abs(dir);
            std::fs::create_dir_all(p.join("images")).unwrap_or_else(|e| fail(&format!("images/: {e}")));
            std::fs::write(p.join("manifest.json"), format!(
                "{}\n",
                serde_json::to_string_pretty(&json!({
                    "format": "compo-project", "version": 10,
                    "canvas": { "width": w, "height": h }, "layers": [],
                })).unwrap()
            )).unwrap_or_else(|e| fail(&format!("write: {e}")));
            format!("created {} ({w}×{h})", p.display())
        }),
        "compo_manifest" => text(manifest_json(&abs(args.get("projectDir").and_then(|v| v.as_str()).unwrap_or_else(|| fail("compo_manifest: projectDir required"))))),
        "compo_apply" => run_ledgered(ledger, args, "compo_apply", || {
            let dir = args.get("projectDir").and_then(|v| v.as_str()).unwrap_or_else(|| fail("compo_apply: projectDir required"));
            let ops = args.get("ops").and_then(|v| v.as_array()).cloned().unwrap_or_else(|| fail("compo_apply: ops array required"));
            let dir = abs(dir);
            let tmp = std::env::temp_dir().join(format!("compo-mcp-ops-{}.json", std::process::id()));
            std::fs::write(&tmp, serde_json::to_vec(&Value::Array(ops)).unwrap()).unwrap_or_else(|e| fail(&format!("ops write: {e}")));
            crate::apply::apply_command(&dir, &tmp);
            let _ = std::fs::remove_file(&tmp);
            manifest_json(&dir)
        }),
        "compo_cut_subject" => run_ledgered(ledger, args, "compo_cut_subject", || {
            let dir = args.get("projectDir").and_then(|v| v.as_str()).unwrap_or_else(|| fail("compo_cut_subject: projectDir required"));
            let before = manifest_json(&abs(dir));
            crate::cut_subject(&abs(dir),
                args.get("layerId").and_then(|v| v.as_str()),
                args.get("model").and_then(|v| v.as_str()));
            let after = manifest_json(&abs(dir));
            // report which layer gained a mask
            let before_v: Value = serde_json::from_str(&before).unwrap_or(json!(null));
            let after_v: Value = serde_json::from_str(&after).unwrap_or(json!(null));
            let mut masked = String::new();
            if let (Some(b), Some(a)) = (before_v.get("layers").and_then(|v| v.as_array()), after_v.get("layers").and_then(|v| v.as_array())) {
                for (bl, al) in b.iter().zip(a) {
                    if bl.get("mask").is_none() && al.get("mask").is_some() {
                        masked = al.get("id").and_then(|v| v.as_str()).unwrap_or("").to_string();
                    }
                }
            }
            json!({ "layer": masked, "masked": !masked.is_empty() }).to_string()
        }),
        "compo_render" => run_ledgered(ledger, args, "compo_render", || {
            let dir = args.get("projectDir").and_then(|v| v.as_str()).unwrap_or_else(|| fail("compo_render: projectDir required"));
            let quality = args.get("quality").and_then(|v| v.as_u64()).unwrap_or(90);
            let dir_p = abs(dir);
            let (w, h, px) = crate::render_project_pub(&dir_p);
            let name = dir_p.file_name().map(|s| s.to_string_lossy().to_string()).unwrap_or_else(|| "render".into());
            let out = match args.get("out").and_then(|v| v.as_str()) {
                Some(o) => abs(o),
                None => dir_p.parent().unwrap_or(&dir_p).join(format!("{name}.png")),
            };
            if out.to_string_lossy().to_lowercase().ends_with(".jpg") || out.to_string_lossy().to_lowercase().ends_with(".jpeg") {
                crate::encode_jpg(&out, w, h, &px, quality as u8);
            } else {
                crate::encode_png(&out, w, h, &px);
            }
            format!("{} ({} bytes)", out.display(), std::fs::metadata(&out).map(|m| m.len()).unwrap_or(0))
        }),
        "compo_probe" => {
            let dir = args.get("projectDir").and_then(|v| v.as_str()).unwrap_or_else(|| fail("compo_probe: projectDir required"));
            // deep: true reads the float composite (0..1 floats, HDR > 1)
            let deep = args.get("deep").and_then(|v| v.as_bool()).unwrap_or(false);
            let (w, h, px, plane) = if deep {
                let m = crate::manifest_of(&abs(dir));
                let (w, h, plane) = crate::compose_deep_project(&m, &abs(dir));
                (w as u32, h as u32, Vec::new(), Some(plane))
            } else {
                let (w, h, px) = crate::render_project_pub(&abs(dir));
                (w, h, px, None)
            };
            let parse2 = |v: &Value| -> (i64, i64) {
                let a = v.as_array().cloned().unwrap_or_default();
                (a.first().and_then(|x| x.as_f64()).unwrap_or(0.0) as i64, a.get(1).and_then(|x| x.as_f64()).unwrap_or(0.0) as i64)
            };
            let parse4 = |v: &Value| -> (i64, i64, i64, i64) {
                let a = v.as_array().cloned().unwrap_or_default();
                (a.first().and_then(|x| x.as_f64()).unwrap_or(0.0) as i64,
                    a.get(1).and_then(|x| x.as_f64()).unwrap_or(0.0) as i64,
                    a.get(2).and_then(|x| x.as_f64()).unwrap_or(0.0) as i64,
                    a.get(3).and_then(|x| x.as_f64()).unwrap_or(0.0) as i64)
            };
            let points: Vec<(i64, i64)> = args.get("points").and_then(|v| v.as_array()).map(|a| a.iter().map(&parse2).collect()).unwrap_or_default();
            let regions: Vec<(i64, i64, i64, i64)> = args.get("regions").and_then(|v| v.as_array()).map(|a| a.iter().map(&parse4).collect()).unwrap_or_default();
            if let Some(plane) = &plane {
                text(crate::probe::probe_deep_json(w as usize, h as usize, plane, &points, &regions).to_string())
            } else {
                text(crate::probe::probe_json(w as usize, h as usize, &px, &points, &regions,
                    args.get("subject").and_then(|v| v.as_bool()).unwrap_or(false), None).to_string())
            }
        }
        "compo_validate" => {
            let dir = args.get("projectDir").and_then(|v| v.as_str()).unwrap_or_else(|| fail("compo_validate: projectDir required"));
            let raw = std::fs::read(abs(dir).join("manifest.json")).unwrap_or_else(|e| fail(&format!("manifest read: {e}")));
            let m: Value = serde_json::from_slice(&raw).unwrap_or_else(|e| fail(&format!("manifest parse: {e}")));
            let mut issues = Vec::new();
            crate::validate::validate_into(&abs(dir), &m, &mut issues);
            if issues.is_empty() {
                let (w, h) = (m.pointer("/canvas/width").and_then(|v| v.as_i64()).unwrap_or(0), m.pointer("/canvas/height").and_then(|v| v.as_i64()).unwrap_or(0));
                let n = m.get("layers").and_then(|v| v.as_array()).map(|a| a.len()).unwrap_or(0);
                text(format!("OK {w}×{h}, {n} layers"))
            } else {
                fail_tool(format!("{} issue{}:\n  - {}", issues.len(), if issues.len() == 1 { "" } else { "s" }, issues.join("\n  - ")))
            }
        }
        "compo_import_psd" => run_ledgered(ledger, args, "compo_import_psd", || {
            let psd = args.get("psdPath").and_then(|v| v.as_str()).unwrap_or_else(|| fail("compo_import_psd: psdPath required"));
            let dir = args.get("projectDir").and_then(|v| v.as_str()).unwrap_or_else(|| fail("compo_import_psd: projectDir required"));
            let bytes = std::fs::read(psd).unwrap_or_else(|e| fail(&format!("{psd}: {e}")));
            let p = crate::psd::parse(&bytes, false);
            let converted = crate::psd::convert::convert(&p);
            std::fs::create_dir_all(dir).unwrap_or_else(|e| fail(&format!("mkdir: {e}")));
            crate::psd::convert::write_project(&abs(dir), &converted);
            format!("imported {psd} → {} ({} layers, {} groups, {} masks)", dir,
                converted.layers_created, converted.groups_created, converted.masks_imported)
        }),
        "compo_status" => {
            let op_id = args.get("opId").and_then(|v| v.as_str());
            // the summary rides along (truncated) — why a call failed matters
            // as much as whether it ran, e.g. "cancelled by the caller"
            match op_id {
                Some(id) => match ledger.get(id) {
                    Some((_, tool, state, summary, at)) => text(json!({ "found": true, "opId": id, "tool": tool, "state": state, "at": iso(*at), "summary": summary.chars().take(160).collect::<String>() }).to_string()),
                    None => text(json!({ "found": false, "opId": id }).to_string()),
                },
                None => {
                    let ops: Vec<Value> = ledger.ops.iter().rev().map(|(id, tool, state, summary, at)|
                        json!({ "opId": id, "tool": tool, "state": state, "at": iso(*at), "summary": summary.chars().take(160).collect::<String>() })).collect();
                    text(json!({ "count": ledger.ops.len(), "ops": ops }).to_string())
                }
            }
        }
        "compo_agent_folders" => text(serde_json::to_string_pretty(&agent_folders_json()).unwrap_or_else(|_| "{}".into())),
        other => fail_tool(format!("unknown tool: {other}")),
    }
}

/// The MCP stdio loop: newline-delimited JSON-RPC. A reader thread keeps
/// draining stdin while a tool runs — `notifications/cancelled` for the
/// in-flight request is matched and turned into the cancel flag ON THAT
/// THREAD (the executor is busy inside the tool call), and the kernels stop
/// at their next scanline checkpoint (≤44 ms budget).
pub fn serve() {
    let mut ledger = Ledger::new();
    crate::set_cancel_panic_mode(true);
    // the cancelled-checkpoint panic is control flow — the reply carries the
    // message, the default stderr print would only pollute the logs
    std::panic::set_hook(Box::new(|_| {}));
    // the id of the request whose tool call is executing right now
    let current: std::sync::Arc<std::sync::Mutex<Option<Value>>> = std::sync::Arc::new(std::sync::Mutex::new(None));
    let (tx, rx) = std::sync::mpsc::channel::<String>();
    {
        let current = std::sync::Arc::clone(&current);
        std::thread::spawn(move || {
            let stdin = std::io::stdin();
            for line in stdin.lock().lines() {
                let Ok(line) = line else { break };
                // consume cancellations right here — the executor cannot
                if let Ok(v) = serde_json::from_str::<Value>(&line) {
                    if v.get("method").and_then(|m| m.as_str()) == Some("notifications/cancelled") {
                        let rid = v.pointer("/params/requestId").cloned();
                        let cur = current.lock().unwrap_or_else(|e| e.into_inner());
                        if *cur == rid {
                            crate::set_cancelled(true);
                        }
                        continue;
                    }
                }
                if tx.send(line).is_err() {
                    break;
                }
            }
        });
    }
    let mut out = std::io::stdout();
    for line in rx {
        if line.trim().is_empty() {
            continue;
        }
        let Ok(v) = serde_json::from_str::<Value>(&line) else { continue };
        let method = v.get("method").and_then(|m| m.as_str()).unwrap_or("");
        let id = v.get("id").cloned();
        let reply = match method {
            "initialize" => json!({
                "jsonrpc": "2.0", "id": id,
                "result": {
                    "protocolVersion": v.pointer("/params/protocolVersion").cloned().unwrap_or(json!("2024-11-05")),
                    "capabilities": { "tools": {} },
                    "serverInfo": { "name": "compo", "version": "0.1.0" },
                },
            }),
            "notifications/initialized" => continue,
            // cancellations are consumed on the reader thread — anything that
            // still arrives here belongs to a finished request: drop it
            "notifications/cancelled" => continue,
            "ping" => json!({ "jsonrpc": "2.0", "id": id, "result": {} }),
            "tools/list" => json!({ "jsonrpc": "2.0", "id": id, "result": tools_list() }),
            "tools/call" => {
                let params = v.get("params").cloned().unwrap_or(json!({}));
                let name = params.get("name").and_then(|n| n.as_str()).unwrap_or("").to_string();
                let args = params.get("arguments").cloned().unwrap_or(json!({}));
                {
                    let mut cur = current.lock().unwrap_or_else(|e| e.into_inner());
                    *cur = id.clone();
                }
                crate::set_cancelled(false);
                let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| call_tool(&mut ledger, &name, &args)));
                {
                    let mut cur = current.lock().unwrap_or_else(|e| e.into_inner());
                    *cur = None;
                }
                crate::set_cancelled(false);
                match result {
                    Ok(r) => json!({ "jsonrpc": "2.0", "id": id, "result": r }),
                    Err(e) => {
                        let cancelled = e.downcast_ref::<&str>().is_some_and(|s| s.contains("compo-cancelled"))
                            || e.downcast_ref::<String>().is_some_and(|s| s.contains("compo-cancelled"));
                        if cancelled {
                            // the unwind skipped run_ledgered's record — the
                            // contract (a cancelled mutating call applied
                            // nothing) still belongs in the ledger
                            if let Some(op_id) = args.get("opId").and_then(|v| v.as_str()) {
                                ledger.record(op_id, &name, "failed", "FAILED: cancelled by the caller (nothing applied)");
                            }
                            json!({ "jsonrpc": "2.0", "id": id, "result": fail_tool("FAILED: cancelled by the caller (nothing applied)".to_string()) })
                        } else {
                            json!({ "jsonrpc": "2.0", "id": id, "result": fail_tool(format!("FAILED: tool {name} panicked")) })
                        }
                    }
                }
            }
            other => json!({ "jsonrpc": "2.0", "id": id, "error": { "code": -32601, "message": format!("method not found: {other}") } }),
        };
        let mut line = serde_json::to_string(&reply).unwrap_or_default();
        line.push('\n');
        out.write_all(line.as_bytes()).unwrap_or_else(|e| fail(&format!("stdio: {e}")));
        out.flush().unwrap_or_else(|e| fail(&format!("stdio: {e}")));
    }
}

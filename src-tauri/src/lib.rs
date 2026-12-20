use std::io::{BufRead, BufReader};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::{Manager, RunEvent, State};

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct BackendInfo {
    pub port: u16,
    pub token: String,
    #[serde(default)]
    pub pid: Option<u32>,
}

#[derive(Default)]
pub struct BackendState {
    pub info: Mutex<Option<BackendInfo>>,
    pub child: Mutex<Option<Child>>,
}

#[tauri::command]
fn front_log(msg: String) {
    eprintln!("[front] {}", msg);
}

static NEW_WINDOW_COUNTER: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(1);

#[tauri::command]
fn open_new_window(app: tauri::AppHandle) -> Result<(), String> {
    let n = NEW_WINDOW_COUNTER.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
    let label = format!("win-{}", n);
    let builder = tauri::WebviewWindowBuilder::new(&app, label, tauri::WebviewUrl::App("index.html".into()))
        .title("Tabby")
        .inner_size(800.0, 600.0)
        .min_inner_size(400.0, 300.0)
        .decorations(false);
    builder.build().map(|_| ()).map_err(|e| e.to_string())
}

#[tauri::command]
fn backend_info(state: State<'_, BackendState>) -> Option<BackendInfo> {
    state.info.lock().unwrap().clone()
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Rect {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Size {
    width: f64,
    height: f64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct DisplayInfo {
    id: u32,
    label: String,
    bounds: Rect,
    #[serde(rename = "workArea")]
    work_area: Rect,
    work_area_size: Size,
    size: Size,
    scale_factor: f64,
    is_primary: bool,
}

#[tauri::command]
fn screen_info(window: tauri::Window) -> serde_json::Value {
    let monitors = window.available_monitors().unwrap_or_default();
    let primary = window.primary_monitor().ok().flatten();
    let primary_pos = primary.as_ref().map(|m| *m.position());
    let mut displays = Vec::new();
    let mut primary_index = 0usize;
    for (i, m) in monitors.iter().enumerate() {
        let scale = m.scale_factor();
        let pos = m.position();
        let size = m.size();
        let is_primary = primary_pos.map(|p| p == *pos).unwrap_or(i == 0);
        if is_primary {
            primary_index = i;
        }
        let w = size.width as f64 / scale;
        let h = size.height as f64 / scale;
        let x = pos.x as f64 / scale;
        let y = pos.y as f64 / scale;
        displays.push(DisplayInfo {
            id: (i + 1) as u32,
            label: m.name().cloned().unwrap_or_else(|| format!("Display {}", i + 1)),
            bounds: Rect { x, y, width: w, height: h },
            work_area: Rect { x, y, width: w, height: h },
            work_area_size: Size { width: w, height: h },
            size: Size { width: w, height: h },
            scale_factor: scale,
            is_primary,
        });
    }
    serde_json::json!({ "displays": displays, "primary": primary_index })
}

fn resource_dir(app: &tauri::App) -> Option<PathBuf> {
    app.path().resource_dir().ok()
}

fn find_node(resource_dir: Option<&PathBuf>) -> PathBuf {
    if let Ok(p) = std::env::var("TABBY_NODE_BINARY") {
        if !p.is_empty() {
            return PathBuf::from(p);
        }
    }
    if let Some(dir) = resource_dir {
        let name = if cfg!(windows) { "node.exe" } else { "node" };
        let candidate = dir.join("bin").join(name);
        if candidate.exists() {
            return candidate;
        }
    }
    PathBuf::from("node")
}

fn find_sidecar(resource_dir: Option<&PathBuf>) -> PathBuf {
    if let Ok(p) = std::env::var("TABBY_SIDECAR_ENTRY") {
        if !p.is_empty() {
            return PathBuf::from(p);
        }
    }
    if let Some(dir) = resource_dir {
        let candidate = dir.join("sidecar").join("src").join("main.js");
        if candidate.exists() {
            return candidate;
        }
    }
    // Development fallback: <repo>/sidecar/src/main.js next to src-tauri/
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join("sidecar")
        .join("src")
        .join("main.js")
}

fn random_token() -> String {
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let pid = std::process::id() as u128;
    let mixed = nanos ^ (pid << 64) ^ 0x9e3779b97f4a7c15u128;
    format!("{:032x}", mixed.wrapping_mul(0x2545F4914F6CDD1Du128))
}

fn spawn_sidecar(app: &tauri::App) {
    let rdir = resource_dir(app);
    let node = find_node(rdir.as_ref());
    let entry = find_sidecar(rdir.as_ref());
    let token = random_token();

    let mut cmd = Command::new(&node);
    cmd.arg(&entry)
        .arg(format!("--token={}", token))
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::inherit());
    if let Ok(exe) = std::env::current_exe() {
        let exe_str = exe.to_string_lossy().to_string();
        let cleaned = exe_str.strip_prefix(r"\\?\").unwrap_or(&exe_str).to_string();
        cmd.env("TABBY_APP_EXECUTABLE", cleaned);
    }
    let argv: Vec<String> = std::env::args().collect();
    if let Ok(json) = serde_json::to_string(&argv) {
        cmd.env("TABBY_APP_ARGS_JSON", json);
    }
    if let Ok(cwd) = std::env::current_dir() {
        cmd.env("TABBY_APP_CWD", cwd.to_string_lossy().to_string());
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    match cmd.spawn() {
        Ok(mut child) => {
            let stdout = child.stdout.take();
            {
                let state = app.state::<BackendState>();
                *state.child.lock().unwrap() = Some(child);
            }
            let handle = app.handle().clone();
            std::thread::spawn(move || {
                if let Some(out) = stdout {
                    let reader = BufReader::new(out);
                    for line in reader.lines().map_while(Result::ok) {
                        eprintln!("[sidecar] {}", line);
                        if let Some(rest) = line.strip_prefix("TABBY_SIDECAR_READY ") {
                            if let Ok(info) = serde_json::from_str::<BackendInfo>(rest) {
                                let state = handle.state::<BackendState>();
                                *state.info.lock().unwrap() = Some(info);
                            }
                        }
                    }
                }
            });
        }
        Err(e) => {
            eprintln!("failed to spawn sidecar ({} {}): {}", node.display(), entry.display(), e);
        }
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        .manage(BackendState::default())
        .plugin(tauri_plugin_single_instance::init(|app, argv, cwd| {
            use tauri::Emitter;
            for (_label, win) in app.webview_windows() {
                let _ = win.unminimize();
                let _ = win.show();
                let _ = win.set_focus();
            }
            let _ = app.emit("tabby-cli", serde_json::json!({ "argv": argv, "cwd": cwd }));
        }))
        .invoke_handler(tauri::generate_handler![backend_info, screen_info, front_log, open_new_window])
        .setup(|app| {
            spawn_sidecar(app);
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building tauri application");

    app.run(|app_handle, event| {
        if let RunEvent::Exit = event {
            let child = {
                let state = app_handle.state::<BackendState>();
                let taken = state.child.lock().unwrap().take();
                taken
            };
            if let Some(mut child) = child {
                let _ = child.kill();
                let _ = child.wait();
            }
        }
    });
}

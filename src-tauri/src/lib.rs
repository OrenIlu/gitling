mod config;
mod git;
mod icon;

use std::collections::HashSet;
use std::os::windows::process::CommandExt;
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use notify_debouncer_mini::notify::{RecommendedWatcher, RecursiveMode};
use notify_debouncer_mini::{new_debouncer, DebounceEventResult, Debouncer};
use tauri::image::Image;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, LogicalSize, Manager, PhysicalPosition, PhysicalSize, WebviewWindow, WindowEvent};
use tauri_plugin_autostart::ManagerExt as _;
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};
use tauri_plugin_opener::OpenerExt;

use config::{Config, Settings};
use git::{FileChange, GitError};

const WIDTH: f64 = 340.0;
const MAX_FLYOUT_H: f64 = 780.0; // room for the cozy garden banner
const MAX_PINNED_H: f64 = 880.0;
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[derive(Default)]
pub struct AppState {
    cfg: Mutex<Config>,
    last_hide: Mutex<Option<Instant>>,
    suppress_blur: AtomicBool,
    busy: Mutex<HashSet<String>>,
    watcher: Mutex<Option<Debouncer<RecommendedWatcher>>>,
    content_h: Mutex<f64>,
    save_gen: AtomicU64,
    dark: AtomicBool,
    tray_key: Mutex<String>,
}

fn st(app: &AppHandle) -> tauri::State<'_, AppState> {
    app.state::<AppState>()
}

fn main_window(app: &AppHandle) -> Option<WebviewWindow> {
    app.get_webview_window("main")
}

fn is_pinned(app: &AppHandle) -> bool {
    st(app).cfg.lock().unwrap().mode == "pinned"
}

fn save_now(app: &AppHandle) {
    let cfg = st(app).cfg.lock().unwrap().clone();
    config::save(&cfg);
}

/// Saves the config after a short quiet period (used while dragging).
fn save_debounced(app: &AppHandle) {
    let gen = st(app).save_gen.fetch_add(1, Ordering::SeqCst) + 1;
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(600));
        if st(&app).save_gen.load(Ordering::SeqCst) == gen {
            save_now(&app);
        }
    });
}

// ------------------------------------------------------------ window layout

fn tray_center(app: &AppHandle) -> Option<(f64, f64)> {
    let tray = app.tray_by_id("main")?;
    let r = tray.rect().ok().flatten()?;
    let p = r.position.to_physical::<f64>(1.0);
    let s = r.size.to_physical::<f64>(1.0);
    if s.width <= 0.0 {
        return None;
    }
    Some((p.x + s.width / 2.0, p.y + s.height / 2.0))
}

/// Sizes the window to the content and, in flyout mode, anchors it above the tray.
fn apply_layout(app: &AppHandle, win: &WebviewWindow) {
    let content = *st(app).content_h.lock().unwrap();
    let content = if content <= 0.0 { 420.0 } else { content };
    let pinned = is_pinned(app);
    let h = content.clamp(120.0, if pinned { MAX_PINNED_H } else { MAX_FLYOUT_H });
    if pinned {
        let _ = win.set_size(LogicalSize::new(WIDTH, h));
        return;
    }
    let center = tray_center(app);
    let monitors = win.available_monitors().unwrap_or_default();
    let mon = center
        .and_then(|(cx, cy)| {
            monitors
                .iter()
                .find(|m| {
                    let p = m.position();
                    let s = m.size();
                    cx >= p.x as f64 && cx < (p.x + s.width as i32) as f64 && cy >= p.y as f64 && cy < (p.y + s.height as i32) as f64
                })
                .cloned()
        })
        .or_else(|| win.primary_monitor().ok().flatten())
        .or_else(|| monitors.first().cloned());
    let Some(mon) = mon else {
        let _ = win.set_size(LogicalSize::new(WIDTH, h));
        return;
    };
    let sf = mon.scale_factor();
    let w = (WIDTH * sf).round() as i32;
    let wa = mon.work_area();
    let margin = (12.0 * sf).round() as i32;
    // Never taller than the work area (the page scrolls instead).
    let hp = ((h * sf).round() as i32).min(wa.size.height as i32 - 2 * margin);
    let left = wa.position.x;
    let top = wa.position.y;
    let right = left + wa.size.width as i32;
    let bottom = top + wa.size.height as i32;
    let mut x = right - w - margin;
    if let Some((cx, _)) = center {
        x = (cx as i32 - w / 2).min(right - w - margin).max(left + margin);
    }
    let y = match center {
        Some((_, cy)) if (cy as i32) < top => top + margin, // taskbar at the top
        _ => bottom - hp - margin,
    };
    let _ = win.set_size(PhysicalSize::new(w as u32, hp as u32));
    let _ = win.set_position(PhysicalPosition::new(x, y));
}

fn position_on_some_monitor(win: &WebviewWindow, x: i32, y: i32) -> bool {
    win.available_monitors().unwrap_or_default().iter().any(|m| {
        let p = m.position();
        let s = m.size();
        x >= p.x - 50 && x < p.x + s.width as i32 - 50 && y >= p.y - 10 && y < p.y + s.height as i32 - 40
    })
}

fn show_main(app: &AppHandle) {
    let Some(win) = main_window(app) else { return };
    if !is_pinned(app) {
        apply_layout(app, &win);
    }
    let _ = win.unminimize();
    let _ = win.show();
    let _ = win.set_focus();
    let _ = app.emit("window-shown", ());
}

fn hide_main(app: &AppHandle) {
    if let Some(win) = main_window(app) {
        let _ = win.hide();
    }
    *st(app).last_hide.lock().unwrap() = Some(Instant::now());
}

fn toggle_main(app: &AppHandle) {
    let Some(win) = main_window(app) else { return };
    let visible = win.is_visible().unwrap_or(false) && !win.is_minimized().unwrap_or(false);
    if visible {
        hide_main(app);
        return;
    }
    // A click on the tray icon first blurs (and hides) the flyout; don't reopen it.
    let recent = st(app).last_hide.lock().unwrap().map(|t| t.elapsed() < Duration::from_millis(350)).unwrap_or(false);
    if recent && !is_pinned(app) {
        return;
    }
    show_main(app);
}

fn round_corners(win: &WebviewWindow) {
    use windows_sys::Win32::Graphics::Dwm::DwmSetWindowAttribute;
    const DWMWA_WINDOW_CORNER_PREFERENCE: u32 = 33;
    const DWMWCP_ROUND: i32 = 2;
    if let Ok(hwnd) = win.hwnd() {
        unsafe {
            DwmSetWindowAttribute(
                hwnd.0 as _,
                DWMWA_WINDOW_CORNER_PREFERENCE,
                &DWMWCP_ROUND as *const i32 as *const _,
                std::mem::size_of::<i32>() as u32,
            );
        }
    }
}

/// Applies Mica (Windows 11) or Acrylic (Windows 10, flyout only). Returns false
/// when neither is available so the UI can paint a solid background instead.
fn apply_vibrancy(win: &WebviewWindow, dark: bool, pinned: bool) -> bool {
    use window_vibrancy::{apply_acrylic, apply_mica, clear_acrylic, clear_mica};
    let _ = clear_mica(win);
    let _ = clear_acrylic(win);
    if apply_mica(win, Some(dark)).is_ok() {
        return true;
    }
    // Acrylic lags badly while dragging on Windows 10, so only use it for the static flyout.
    if !pinned {
        let tint = if dark { (30, 30, 36, 200) } else { (243, 243, 246, 200) };
        if apply_acrylic(win, Some(tint)).is_ok() {
            return true;
        }
    }
    false
}

fn register_hotkey(app: &AppHandle, hotkey: &str) -> Result<(), String> {
    let gs = app.global_shortcut();
    let _ = gs.unregister_all();
    if hotkey.trim().is_empty() {
        return Ok(());
    }
    let acc = hotkey
        .split('+')
        .map(|p| match p.trim() {
            "Win" | "Windows" | "Meta" => "Super",
            other => other,
        })
        .collect::<Vec<_>>()
        .join("+");
    gs.register(acc.as_str()).map_err(|e| e.to_string())
}

fn apply_autostart(app: &AppHandle, on: bool) {
    if cfg!(debug_assertions) {
        return; // don't register the dev binary
    }
    let al = app.autolaunch();
    let _ = if on { al.enable() } else { al.disable() };
    remove_legacy_autostart();
}

/// The app used to be called "Git Widget": drop its old startup entry so it
/// doesn't launch a stale copy next to Gitling.
fn remove_legacy_autostart() {
    use winreg::{enums::HKEY_CURRENT_USER, enums::KEY_ALL_ACCESS, RegKey};
    let hk = RegKey::predef(HKEY_CURRENT_USER);
    for path in [
        r"Software\Microsoft\Windows\CurrentVersion\Run",
        r"Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run",
    ] {
        if let Ok(k) = hk.open_subkey_with_flags(path, KEY_ALL_ACCESS) {
            let _ = k.delete_value("Git Widget");
        }
    }
}

fn set_tray(app: &AppHandle, state: &str, tooltip: &str) {
    let light = icon::taskbar_is_light();
    let cozy = st(app).cfg.lock().unwrap().settings.cozy;
    let key = format!("{state}|{light}|{cozy}|{tooltip}");
    {
        let s = st(app);
        let mut k = s.tray_key.lock().unwrap();
        if *k == key {
            return;
        }
        *k = key;
    }
    if let Some(tray) = app.tray_by_id("main") {
        let rgba = if cozy { icon::render_pot(state) } else { icon::render(state, light) };
        let _ = tray.set_icon(Some(Image::new_owned(rgba, icon::SIZE, icon::SIZE)));
        let _ = tray.set_tooltip(Some(tooltip));
    }
}

// ------------------------------------------------------------ commands: app

#[tauri::command]
fn get_config(state: tauri::State<'_, AppState>) -> Config {
    state.cfg.lock().unwrap().clone()
}

#[tauri::command]
fn config_path() -> String {
    config::dir().join("config.json").to_string_lossy().into_owned()
}

#[tauri::command]
fn set_groups(app: AppHandle, groups: Vec<config::RepoGroup>) {
    st(&app).cfg.lock().unwrap().groups = groups;
    save_now(&app);
}

#[tauri::command]
fn set_repos(app: AppHandle, repos: Vec<String>, current: Option<String>) {
    {
        let s = st(&app);
        let mut c = s.cfg.lock().unwrap();
        c.repos = repos;
        c.current_repo = current;
    }
    save_now(&app);
}

#[tauri::command]
fn save_settings(app: AppHandle, settings: Settings) -> Result<(), String> {
    let old = {
        let s = st(&app);
        let mut c = s.cfg.lock().unwrap();
        std::mem::replace(&mut c.settings, settings.clone())
    };
    save_now(&app);
    if old.launch_at_startup != settings.launch_at_startup {
        apply_autostart(&app, settings.launch_at_startup);
    }
    if old.cozy != settings.cozy {
        // Redraw the tray icon in the other style on the next update.
        st(&app).tray_key.lock().unwrap().clear();
    }
    if old.hotkey != settings.hotkey {
        register_hotkey(&app, &settings.hotkey)?;
    }
    Ok(())
}

#[tauri::command]
fn set_mode(app: AppHandle, mode: String) {
    let pos = {
        let s = st(&app);
        let mut c = s.cfg.lock().unwrap();
        c.mode = if mode == "pinned" { "pinned".into() } else { "flyout".into() };
        c.pinned_pos
    };
    save_now(&app);
    let Some(win) = main_window(&app) else { return };
    let pinned = mode == "pinned";
    let _ = win.set_skip_taskbar(!pinned);
    let _ = win.set_always_on_top(true);
    if pinned {
        if let Some((x, y)) = pos {
            if position_on_some_monitor(&win, x, y) {
                let _ = win.set_position(PhysicalPosition::new(x, y));
            }
        }
        apply_layout(&app, &win);
        let _ = win.show();
    } else {
        apply_layout(&app, &win);
        let _ = win.show();
        let _ = win.set_focus();
    }
}

#[tauri::command]
fn set_content_height(app: AppHandle, height: f64) {
    *st(&app).content_h.lock().unwrap() = height;
    if let Some(win) = main_window(&app) {
        apply_layout(&app, &win);
    }
}

#[tauri::command]
fn hide_window(app: AppHandle) {
    hide_main(&app);
}

#[tauri::command]
fn minimize_window(app: AppHandle) {
    if let Some(win) = main_window(&app) {
        let _ = win.minimize();
    }
}

#[tauri::command]
fn quit_app(app: AppHandle) {
    save_now(&app);
    app.exit(0);
}

#[tauri::command]
fn set_suppress_blur(state: tauri::State<'_, AppState>, on: bool) {
    state.suppress_blur.store(on, Ordering::SeqCst);
}

#[tauri::command]
fn set_tray_state(app: AppHandle, state: String, tooltip: String) {
    set_tray(&app, &state, &tooltip);
}

#[tauri::command]
fn apply_theme(app: AppHandle, dark: bool) -> bool {
    st(&app).dark.store(dark, Ordering::SeqCst);
    let pinned = is_pinned(&app);
    main_window(&app).map(|w| apply_vibrancy(&w, dark, pinned)).unwrap_or(false)
}

#[tauri::command]
fn watch_repo(app: AppHandle, repo: Option<String>) {
    let state = st(&app);
    let mut slot = state.watcher.lock().unwrap();
    *slot = None;
    let Some(repo) = repo else { return };
    let app2 = app.clone();
    let repo2 = repo.clone();
    let deb = new_debouncer(Duration::from_millis(300), move |res: DebounceEventResult| {
        let Ok(events) = res else { return };
        let relevant = events.iter().any(|e| {
            let p = e.path.to_string_lossy().to_lowercase();
            !(p.contains("\\.git\\objects") || p.contains("\\.git\\logs") || p.ends_with(".lock") || p.ends_with("fetch_head"))
        });
        if relevant {
            let _ = app2.emit("repo-changed", &repo2);
        }
    });
    if let Ok(mut d) = deb {
        if d.watcher().watch(Path::new(&repo), RecursiveMode::Recursive).is_ok() {
            *slot = Some(d);
        }
    }
}

fn editor_available(editor: &str) -> bool {
    if editor.trim().is_empty() {
        return false;
    }
    std::process::Command::new("where")
        .arg(editor)
        .creation_flags(CREATE_NO_WINDOW)
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .status()
        .map(|s| s.success())
        .unwrap_or(false)
}

fn launch_editor(editor: &str, target: &str) -> bool {
    std::process::Command::new("cmd")
        .args(["/C", editor, target])
        .creation_flags(CREATE_NO_WINDOW)
        .spawn()
        .is_ok()
}

#[tauri::command]
async fn open_file(app: AppHandle, repo: String, path: String, editor: String) -> Result<(), GitError> {
    tauri::async_runtime::spawn_blocking(move || {
        let full = Path::new(&repo).join(path.replace('/', "\\"));
        let full_s = full.to_string_lossy().into_owned();
        if editor_available(&editor) && launch_editor(&editor, &full_s) {
            return Ok(());
        }
        app.opener().open_path(full_s, None::<&str>).map_err(|e| GitError::msg(e.to_string()))
    })
    .await
    .map_err(|e| GitError::msg(e.to_string()))?
}

#[tauri::command]
async fn open_repo_in_editor(app: AppHandle, repo: String, editor: String) -> Result<(), GitError> {
    tauri::async_runtime::spawn_blocking(move || {
        if editor_available(&editor) && launch_editor(&editor, &repo) {
            return Ok(());
        }
        app.opener().open_path(repo, None::<&str>).map_err(|e| GitError::msg(e.to_string()))
    })
    .await
    .map_err(|e| GitError::msg(e.to_string()))?
}

// ------------------------------------------------------------ commands: git

async fn blocking<T: Send + 'static>(f: impl FnOnce() -> Result<T, GitError> + Send + 'static) -> Result<T, GitError> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(|e| GitError::msg(e.to_string()))?
}

/// One git write operation at a time per repo.
struct BusyGuard {
    app: AppHandle,
    repo: String,
}

impl Drop for BusyGuard {
    fn drop(&mut self) {
        st(&self.app).busy.lock().unwrap().remove(&self.repo);
    }
}

fn acquire(app: &AppHandle, repo: &str) -> Result<BusyGuard, GitError> {
    let key = repo.to_lowercase();
    if !st(app).busy.lock().unwrap().insert(key.clone()) {
        return Err(GitError { message: "Another git operation is still running".into(), stderr: String::new(), kind: "busy".into() });
    }
    Ok(BusyGuard { app: app.clone(), repo: key })
}

#[tauri::command]
async fn git_status(repo: String) -> Result<git::Status, GitError> {
    blocking(move || git::status(&repo)).await
}

#[tauri::command]
async fn git_log(repo: String) -> Result<Vec<git::Commit>, GitError> {
    blocking(move || git::log(&repo)).await
}

#[tauri::command]
async fn git_branches(repo: String) -> Result<git::Branches, GitError> {
    blocking(move || git::branches(&repo)).await
}

#[tauri::command]
async fn git_garden(repo: String, today_start: i64) -> Result<git::GardenStats, GitError> {
    blocking(move || git::garden(&repo, today_start)).await
}

#[tauri::command]
async fn check_repo(path: String) -> Result<String, GitError> {
    blocking(move || git::check_repo(&path)).await
}

#[tauri::command]
async fn git_commit(app: AppHandle, repo: String, paths: Vec<String>, message: String, push: bool) -> Result<String, GitError> {
    let guard = acquire(&app, &repo)?;
    blocking(move || {
        let _guard = guard;
        let msg = git::commit(&repo, &paths, &message)?;
        if !push {
            return Ok(msg);
        }
        match git::push(&repo) {
            Ok(p) => Ok(format!("{msg} · {}", p.trim_start_matches("✓ "))),
            Err(mut e) => {
                e.message = format!("Committed, but push failed: {}", e.message);
                Err(e)
            }
        }
    })
    .await
}

#[tauri::command]
async fn git_push(app: AppHandle, repo: String) -> Result<String, GitError> {
    let guard = acquire(&app, &repo)?;
    blocking(move || {
        let _guard = guard;
        git::push(&repo)
    })
    .await
}

#[tauri::command]
async fn git_pull(app: AppHandle, repo: String, mode: String) -> Result<String, GitError> {
    let guard = acquire(&app, &repo)?;
    blocking(move || {
        let _guard = guard;
        git::pull(&repo, &mode)
    })
    .await
}

#[tauri::command]
async fn git_fetch(app: AppHandle, repo: String) -> Result<String, GitError> {
    let guard = acquire(&app, &repo)?;
    blocking(move || {
        let _guard = guard;
        git::fetch(&repo)
    })
    .await
}

#[tauri::command]
async fn git_switch(app: AppHandle, repo: String, name: String, kind: String) -> Result<String, GitError> {
    let guard = acquire(&app, &repo)?;
    blocking(move || {
        let _guard = guard;
        git::switch(&repo, &name, &kind)
    })
    .await
}

#[tauri::command]
async fn git_merge(app: AppHandle, repo: String, branch: String) -> Result<String, GitError> {
    let guard = acquire(&app, &repo)?;
    blocking(move || {
        let _guard = guard;
        git::merge(&repo, &branch)
    })
    .await
}

#[tauri::command]
async fn git_merge_abort(app: AppHandle, repo: String) -> Result<String, GitError> {
    let guard = acquire(&app, &repo)?;
    blocking(move || {
        let _guard = guard;
        git::merge_abort(&repo)
    })
    .await
}

#[tauri::command]
async fn git_discard(app: AppHandle, repo: String, files: Vec<FileChange>) -> Result<(), GitError> {
    let guard = acquire(&app, &repo)?;
    blocking(move || {
        let _guard = guard;
        git::discard(&repo, &files)
    })
    .await
}

// ------------------------------------------------------------ setup

fn build_tray(app: &tauri::App) -> tauri::Result<()> {
    let open = MenuItem::with_id(app, "open", "Open", true, None::<&str>)?;
    let pull = MenuItem::with_id(app, "pull", "Pull", true, None::<&str>)?;
    let push = MenuItem::with_id(app, "push", "Push", true, None::<&str>)?;
    let settings = MenuItem::with_id(app, "settings", "Settings", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
    let sep1 = PredefinedMenuItem::separator(app)?;
    let sep2 = PredefinedMenuItem::separator(app)?;
    let menu = Menu::with_items(app, &[&open, &sep1, &pull, &push, &settings, &sep2, &quit])?;
    let light = icon::taskbar_is_light();
    TrayIconBuilder::with_id("main")
        .icon(Image::new_owned(icon::render("clean", light), icon::SIZE, icon::SIZE))
        .tooltip("Gitling")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
                toggle_main(tray.app_handle());
            }
        })
        .on_menu_event(|app, event| match event.id().as_ref() {
            "open" => show_main(app),
            "settings" => {
                show_main(app);
                let _ = app.emit("tray-action", "settings");
            }
            "pull" | "push" => {
                let _ = app.emit("tray-action", event.id().as_ref());
            }
            "quit" => {
                save_now(app);
                app.exit(0);
            }
            _ => {}
        })
        .build(app)?;
    Ok(())
}

pub fn run() {
    let cfg = config::load();
    let state = AppState { cfg: Mutex::new(cfg), ..Default::default() };

    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| show_main(app)))
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, _shortcut, event| {
                    if event.state() == ShortcutState::Pressed {
                        show_main(app);
                    }
                })
                .build(),
        )
        .plugin(tauri_plugin_autostart::init(tauri_plugin_autostart::MacosLauncher::LaunchAgent, None))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .manage(state)
        .setup(|app| {
            build_tray(app)?;
            let handle = app.handle().clone();
            let win = app.get_webview_window("main").expect("main window");
            round_corners(&win);

            let h2 = handle.clone();
            win.on_window_event(move |event| match event {
                WindowEvent::Focused(false) => {
                    if !is_pinned(&h2) && !st(&h2).suppress_blur.load(Ordering::SeqCst) {
                        hide_main(&h2);
                    }
                }
                WindowEvent::Moved(pos) => {
                    if is_pinned(&h2) && main_window(&h2).map(|w| w.is_visible().unwrap_or(false) && !w.is_minimized().unwrap_or(false)).unwrap_or(false) {
                        st(&h2).cfg.lock().unwrap().pinned_pos = Some((pos.x, pos.y));
                        save_debounced(&h2);
                    }
                }
                WindowEvent::CloseRequested { api, .. } => {
                    api.prevent_close();
                    hide_main(&h2);
                }
                _ => {}
            });

            let (hotkey, launch, mode, pos, first_run, no_repos) = {
                let s = st(&handle);
                let c = s.cfg.lock().unwrap();
                (c.settings.hotkey.clone(), c.settings.launch_at_startup, c.mode.clone(), c.pinned_pos, !c.first_run_done, c.repos.is_empty())
            };
            if let Err(e) = register_hotkey(&handle, &hotkey) {
                eprintln!("could not register hotkey {hotkey}: {e}");
            }
            apply_autostart(&handle, launch);
            if first_run {
                st(&handle).cfg.lock().unwrap().first_run_done = true;
                save_now(&handle);
            }

            if mode == "pinned" {
                let _ = win.set_skip_taskbar(false);
                if let Some((x, y)) = pos {
                    if position_on_some_monitor(&win, x, y) {
                        let _ = win.set_position(PhysicalPosition::new(x, y));
                    }
                }
                let _ = win.show();
            } else if first_run || no_repos {
                // Show the flyout once so new users can find it.
                let h3 = handle.clone();
                std::thread::spawn(move || {
                    std::thread::sleep(Duration::from_millis(700));
                    let h4 = h3.clone();
                    let _ = h3.run_on_main_thread(move || show_main(&h4));
                });
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_config,
            config_path,
            set_repos,
            set_groups,
            save_settings,
            set_mode,
            set_content_height,
            hide_window,
            minimize_window,
            quit_app,
            set_suppress_blur,
            set_tray_state,
            apply_theme,
            watch_repo,
            open_file,
            open_repo_in_editor,
            git_status,
            git_log,
            git_branches,
            git_garden,
            check_repo,
            git_commit,
            git_push,
            git_pull,
            git_fetch,
            git_switch,
            git_merge,
            git_merge_abort,
            git_discard,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Gitling");
}

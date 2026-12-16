//! Persistent settings stored as JSON in %APPDATA%\git-widget\config.json.

use serde::{Deserialize, Serialize};
use std::path::PathBuf;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct Settings {
    pub launch_at_startup: bool,
    pub hotkey: String,
    /// Minutes between background fetches; 0 = off.
    pub fetch_interval: u32,
    /// "ff-only" | "merge" | "rebase"
    pub pull_mode: String,
    pub editor: String,
    /// "system" | "light" | "dark"
    pub theme: String,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            launch_at_startup: true,
            hotkey: "Win+Shift+G".into(),
            fetch_interval: 5,
            pull_mode: "ff-only".into(),
            editor: "code".into(),
            theme: "system".into(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct Config {
    pub repos: Vec<String>,
    pub current_repo: Option<String>,
    /// "flyout" | "pinned"
    pub mode: String,
    pub pinned_pos: Option<(i32, i32)>,
    pub settings: Settings,
    pub first_run_done: bool,
}

impl Default for Config {
    fn default() -> Self {
        Self {
            repos: vec![],
            current_repo: None,
            mode: "flyout".into(),
            pinned_pos: None,
            settings: Settings::default(),
            first_run_done: false,
        }
    }
}

pub fn dir() -> PathBuf {
    let base = std::env::var("APPDATA").unwrap_or_else(|_| ".".into());
    PathBuf::from(base).join("git-widget")
}

fn file() -> PathBuf {
    dir().join("config.json")
}

pub fn load() -> Config {
    std::fs::read_to_string(file())
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

pub fn save(cfg: &Config) {
    let d = dir();
    if std::fs::create_dir_all(&d).is_err() {
        return;
    }
    if let Ok(json) = serde_json::to_string_pretty(cfg) {
        let tmp = d.join("config.json.tmp");
        if std::fs::write(&tmp, json).is_ok() {
            let _ = std::fs::rename(&tmp, file());
        }
    }
}

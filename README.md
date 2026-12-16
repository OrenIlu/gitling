# gitTray — Git Widget

A tiny Windows git client that lives in the system tray. View commits and branches and do the everyday actions (commit, push, pull, switch branch, discard), and nothing else.

Built with **Tauri 2** (Rust backend, vanilla TypeScript frontend). Git operations shell out to your installed `git.exe`, so your existing credentials, SSH keys and config just work.

## Features

- **Tray flyout:** left-click the tray icon to toggle. It sits above the tray, closes on blur or Esc, and sizes itself to its content (max 600 px).
- **Pinned mode:** the pin button turns it into a small always-on-top window that you can drag. It remembers its position, and the mode is kept across restarts.
- **Global hotkey:** `Win+Shift+G` by default (configurable).
- **Tray icon states:** grey means clean, a blue dot means uncommitted changes, orange means ahead/behind, and red means a conflict or a failed operation. The tooltip shows `repo · branch · N changed · ↑a ↓b`.
- **Changes:** check files to include them. Hover a row to discard it (inline confirm). Click a filename to open it in VS Code, or in the default app if VS Code isn't installed. Untracked files go to the **Recycle Bin** and are never deleted outright.
- **Commit area:** **Enter** commits and **Ctrl+Enter** commits and pushes. Pull and Push show behind/ahead badges.
- **Recent:** the last 8 commits. A blue `↑` marks unpushed commits. Click a commit to copy its short hash.
- **Branch switcher:** search box, local branches, then remote-only branches (choosing one creates a tracking branch), plus *New branch from…*. It warns before switching when you have uncommitted changes.
- **Merge:** hover a branch in the switcher and click **⤵ Merge** to merge it into the current branch (with an inline confirm). On conflicts, the status line shows `Merging · N conflicts · Open · Abort`. Resolve the conflicts in your editor, then **Commit merge**. The message is optional; leave it empty to keep git's default.
- **Repo switcher:** saved repos. Add one with the folder picker or by dragging a folder onto the panel. Right-click a repo to remove it from the list.
- **Background fetch** (off / 2 / 5 / 15 min). A file watcher refreshes status automatically.
- **Settings:** launch at startup, hotkey, auto-fetch, pull mode (ff-only / merge / rebase), editor command, theme (follow Windows / light / dark).
- Mica (Windows 11) or Acrylic (Windows 10 flyout) background, with a solid fallback.

Settings are stored in `%APPDATA%\git-widget\config.json`.

## Development

Prerequisites: Node.js, Rust (stable, MSVC), Visual Studio C++ build tools, WebView2 (ships with Windows 10/11).

```powershell
npm install
npm run tauri dev
```

Run the git-layer tests (they create temporary repos):

```powershell
cd src-tauri; cargo test --lib
```

## Building an installer

```powershell
npm run tauri build
```

The MSI and NSIS installers are written to `src-tauri/target/release/bundle/`.

To regenerate the app icon: `powershell -File scripts/make-icon.ps1`, then `npx tauri icon app-icon.png`.

## Project layout

```
src/                 frontend (index.html, main.ts, styles.css)
src-tauri/src/
  lib.rs             tray, flyout/pinned window, hotkey, watcher, commands
  git.rs             git CLI wrapper: status/log/branches/commit/push/pull/fetch/switch/discard
  icon.rs            tray icon renderer (branch glyph + status dot)
  config.rs          JSON settings in %APPDATA%\git-widget
```

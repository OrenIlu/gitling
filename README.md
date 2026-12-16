# Gitling

A tiny Windows git client that lives in the system tray. View commits and branches and do the everyday actions (commit, push, pull, switch branch, discard), and nothing else.

Built with **Tauri 2** (Rust backend, vanilla TypeScript frontend). Git operations shell out to your installed `git.exe`, so your existing credentials, SSH keys and config just work.

## Download

1. Go to the [latest release](https://github.com/OrenIlu/gitling/releases/latest) and download `Gitling_…_x64-setup.exe` under **Assets**.
2. Run it. Windows may ask for permission to make changes, and the installer asks whether to install **just for you** or **for everyone** on the PC (into Program Files). Gitling then appears in the system tray as a little sprout pot.
3. Click the pot (or press **Win+Shift+G**), then **+ Add repository…**.

Gitling needs [Git for Windows](https://git-scm.com/download/win). It checks for updates on its own, shows a banner and a notification when a new version is out, and installs it with one click. You can turn the automatic check off in Settings.

The installer isn't code-signed yet, so Windows may show "Windows protected your PC" the first time. Click **More info → Run anyway**. See the [code signing policy](#code-signing-policy) and [privacy policy](#privacy-policy).

## Features

- **Tray flyout:** left-click the tray icon to toggle. It sits above the tray, closes on blur or Esc, and sizes itself to its content (max 780 px, never taller than the screen).
- **Pinned mode:** the pin button turns it into a small always-on-top window that you can drag. It remembers its position, and the mode is kept across restarts.
- **Global hotkey:** `Win+Shift+G` by default (configurable).
- **Tray icon:** a pixel-art sprout in a pot (also the app icon). No dot means clean, a blue dot means uncommitted changes, orange means ahead/behind, and red means a conflict or a failed operation. The tooltip shows `repo · branch · N changed · ↑a ↓b`.
- **Changes:** check files to include them. Hover a row to discard it (inline confirm). Click a filename to open it in VS Code, or in the default app if VS Code isn't installed. Untracked files go to the **Recycle Bin** and are never deleted outright.
- **Commit area:** **Enter** commits and **Ctrl+Enter** commits and pushes. Pull and Push show behind/ahead badges.
- **Recent:** the last 8 commits. A blue `↑` marks unpushed commits. Click a commit to copy its short hash.
- **Branch switcher:** search box, local branches, then remote-only branches (choosing one creates a tracking branch), plus *New branch from…*. It warns before switching when you have uncommitted changes.
- **Merge:** hover a branch in the switcher and click **⤵ Merge** to merge it into the current branch (with an inline confirm). On conflicts, the status line shows `Merging · N conflicts · Open · Abort`. Resolve the conflicts in your editor, then **Commit merge**. The message is optional; leave it empty to keep git's default.
- **Repo switcher:** saved repos. Add one with the folder picker or by dragging a folder onto the panel. Right-click a repo to move it into a group (or make a new one) or to remove it from the list. Groups collapse with a click (a collapsed group still shows the repo you're in), and right-clicking a group header renames, reorders or deletes it. Deleting a group keeps its repos, ungrouped.
- **Background fetch** (off / 2 / 5 / 15 min). A file watcher refreshes status automatically.
- **Cozy garden** (on by default, switch it off in Settings): a pixel-art tree that grows with the repo's commit count on a log scale, so a 50k-commit monorepo still fits. Extra branches add boughs, tags hang as fruit, contributors are birds, and today's push opens blossoms and sends up a kite. Sprout-blob visitors walk the park path, one per author active this week. Your daily commit streak brings wildflowers, then a dog (7 days) and a cat (14). Benches, a lamp, an arbor, a pond and an ice-cream cart unlock at 300 / 1k / 3k / 8k / 5k commits. The sky follows the time of day and the season, and rain falls while you're behind. The status line shows a weather icon (sun, cloud, rain, storm, moon).
- **Settings:** launch at startup, hotkey, auto-fetch, pull mode (ff-only / merge / rebase), editor command, theme (follow Windows / light / dark), cozy garden, automatic update checks, plus the version and a **Check for updates** button.
- Mica (Windows 11) or Acrylic (Windows 10 flyout) background, with a solid fallback.

Settings are stored in `%APPDATA%\gitling\config.json`.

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

The installer is written to `src-tauri/target/release/bundle/nsis/`. A local build needs the update-signing key in the environment (see below). Without it, the build still produces the installer but fails at the signing step.

## Releasing a new version

Releases are built and published by GitHub Actions (`.github/workflows/release.yml`) whenever a `v*` tag is pushed. The version lives in `package.json` only.

```powershell
npm version patch    # or minor / major: bumps package.json, commits and tags v0.1.1
git push --follow-tags
```

The workflow builds the installer, signs the update and publishes a GitHub Release with the installer and `latest.json`. Installed copies of Gitling pick it up within a few hours, or straight away with **Settings → Check for updates**.

One-time setup: the repo has two Actions secrets holding the update-signing key, which lives in `%USERPROFILE%\.tauri\` on the release machine:

- `TAURI_SIGNING_PRIVATE_KEY` holds the contents of `gitling.key`.
- `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` holds the contents of `gitling.key.password`.

Keep a backup of that key. If it's lost, existing installs can't verify new updates and would have to reinstall by hand. The public half is in `src-tauri/tauri.conf.json`.

To regenerate the app icons from the pixel-art pot: `powershell -File scripts/make-icons.ps1`. It writes every size straight into `src-tauri/icons` with crisp pixel scaling. Don't use `npx tauri icon`, which blurs pixel art.

The installer's pixel art (the garden sidebar on the Welcome and Finish pages, and the pot in the page header) is drawn by the app's own garden renderer. Regenerate it with `npm run installer-art`, which writes `src-tauri/installer/*.bmp`.

## Project layout

```
src/                 frontend (main.ts, garden.ts for the tree + park, styles.css)
src-tauri/src/
  lib.rs             tray, flyout/pinned window, hotkey, watcher, commands
  git.rs             git CLI wrapper: status/log/branches/commit/push/pull/fetch/switch/discard
  icon.rs            tray icon renderer (branch glyph + status dot)
  config.rs          JSON settings in %APPDATA%\gitling
```

## Code signing policy

Free code signing provided by [SignPath.io](https://about.signpath.io), certificate by [SignPath Foundation](https://signpath.org).

- Committers and reviewers: [OrenIlu](https://github.com/OrenIlu)
- Approvers: [OrenIlu](https://github.com/OrenIlu)

Only installers built by this repository's GitHub Actions [release workflow](.github/workflows/release.yml) from its own source code are signed, and each release is approved by hand. Changes from anyone outside the team above are reviewed before they're merged. See also the [privacy policy](#privacy-policy).

## Privacy policy

Gitling collects no analytics, telemetry or personal data, and has no servers of its own. It makes network connections only in these cases:

- **Git operations.** When you fetch, pull or push, or turn on auto-fetch in Settings, your installed `git.exe` talks to the remotes configured in your repositories, using your own git credentials.
- **Update checks.** Gitling asks GitHub (`github.com`) whether a newer release exists, and downloads it only when you click **Update**. This sends nothing but a standard web request. You can turn off automatic checks in Settings.

Your settings (the repo list, groups and preferences) stay on your PC in `%APPDATA%\gitling\config.json`. By default Gitling starts with Windows by adding itself to your user's startup programs. You can turn this off in Settings, and uninstalling removes it.

## License

[MIT](LICENSE). Use it, change it and share it freely. It comes with no warranty.

//! Git operations, implemented by shelling out to the user's git.exe so that
//! existing credentials, SSH keys and config all just work.

use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::io::Write;
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[derive(Debug, Clone, Serialize)]
pub struct GitError {
    pub message: String,
    pub stderr: String,
    /// "git" | "spawn" | "needs_merge" | "rejected" | "busy" | "other"
    pub kind: String,
}

impl GitError {
    pub fn msg(m: impl Into<String>) -> Self {
        Self { message: m.into(), stderr: String::new(), kind: "other".into() }
    }
    fn with_kind(mut self, kind: &str, message: &str) -> Self {
        self.kind = kind.into();
        self.message = message.into();
        self
    }
}

pub type GResult<T> = Result<T, GitError>;

/// Picks the most useful line of git's stderr for a one-line message.
fn summarize(stderr: &str) -> String {
    let lines: Vec<&str> = stderr.lines().map(str::trim).filter(|l| !l.is_empty()).collect();
    let pick = lines
        .iter()
        .find(|l| l.starts_with("fatal:") || l.starts_with("error:"))
        .or_else(|| lines.iter().find(|l| !l.starts_with("hint:")))
        .copied()
        .unwrap_or("git failed");
    let s = pick.trim_start_matches("fatal:").trim_start_matches("error:").trim();
    let mut out = s.to_string();
    if let Some(c) = out.get(..1) {
        out = c.to_uppercase() + &out[1..];
    }
    out
}

/// Runs git and returns (stdout, stderr).
pub fn run(repo: &str, args: &[&str], input: Option<&[u8]>) -> GResult<(String, String)> {
    let mut cmd = Command::new("git");
    cmd.args(args)
        .current_dir(repo)
        .creation_flags(CREATE_NO_WINDOW)
        .env("GIT_OPTIONAL_LOCKS", "0")
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("LC_ALL", "C")
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .stdin(if input.is_some() { Stdio::piped() } else { Stdio::null() });
    let mut child = cmd.spawn().map_err(|e| GitError {
        message: format!("Could not run git: {e}"),
        stderr: String::new(),
        kind: "spawn".into(),
    })?;
    if let Some(data) = input {
        if let Some(mut stdin) = child.stdin.take() {
            let _ = stdin.write_all(data);
        }
    }
    let out = child.wait_with_output().map_err(|e| GitError::msg(e.to_string()))?;
    let stdout = String::from_utf8_lossy(&out.stdout).into_owned();
    let stderr = String::from_utf8_lossy(&out.stderr).into_owned();
    if out.status.success() {
        Ok((stdout, stderr))
    } else {
        let detail = if stdout.trim().is_empty() { stderr.clone() } else { format!("{stdout}\n{stderr}") };
        Err(GitError { message: summarize(&detail), stderr: detail.trim().to_string(), kind: "git".into() })
    }
}

pub fn git(repo: &str, args: &[&str]) -> GResult<String> {
    run(repo, args, None).map(|(o, _)| o)
}

// ---------------------------------------------------------------- status

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FileChange {
    pub path: String,
    pub orig_path: Option<String>,
    /// Display letter: M A D R U ?
    pub letter: String,
    /// Index (X) and worktree (Y) status characters from porcelain v2.
    pub x: String,
    pub y: String,
    pub untracked: bool,
    pub conflict: bool,
}

#[derive(Debug, Clone, Serialize, Default)]
pub struct Status {
    pub branch: Option<String>,
    pub head_oid: Option<String>,
    pub upstream: Option<String>,
    pub ahead: u32,
    pub behind: u32,
    pub files: Vec<FileChange>,
    pub fetched_at: Option<u64>,
    pub detached: bool,
    pub merging: bool,
}

fn letter_for(x: char, y: char) -> String {
    let c = match (x, y) {
        ('A', _) => 'A',
        ('R', _) | ('C', _) => 'R',
        (_, c) if c != '.' => c,
        (c, _) => c,
    };
    match c {
        'T' => "M".into(),
        'C' => "A".into(),
        c => c.to_string(),
    }
}

pub fn git_dir(repo: &str) -> Option<PathBuf> {
    git(repo, &["rev-parse", "--absolute-git-dir"]).ok().map(|s| PathBuf::from(s.trim()))
}

pub fn status(repo: &str) -> GResult<Status> {
    let out = git(repo, &["status", "--porcelain=v2", "--branch", "-z", "--untracked-files=all"])?;
    let mut st = Status::default();
    let mut tokens = out.split('\0');
    while let Some(tok) = tokens.next() {
        if tok.is_empty() {
            continue;
        }
        if let Some(h) = tok.strip_prefix("# ") {
            if let Some(v) = h.strip_prefix("branch.oid ") {
                if v != "(initial)" {
                    st.head_oid = Some(v.to_string());
                }
            } else if let Some(v) = h.strip_prefix("branch.head ") {
                if v == "(detached)" {
                    st.detached = true;
                } else {
                    st.branch = Some(v.to_string());
                }
            } else if let Some(v) = h.strip_prefix("branch.upstream ") {
                st.upstream = Some(v.to_string());
            } else if let Some(v) = h.strip_prefix("branch.ab ") {
                for p in v.split_whitespace() {
                    if let Some(n) = p.strip_prefix('+') {
                        st.ahead = n.parse().unwrap_or(0);
                    } else if let Some(n) = p.strip_prefix('-') {
                        st.behind = n.parse().unwrap_or(0);
                    }
                }
            }
            continue;
        }
        let kind = tok.as_bytes()[0];
        match kind {
            b'1' | b'2' | b'u' => {
                let nfields = match kind { b'1' => 9, b'2' => 10, _ => 11 };
                let parts: Vec<&str> = tok.splitn(nfields, ' ').collect();
                if parts.len() < nfields {
                    continue;
                }
                let xy: Vec<char> = parts[1].chars().collect();
                let (x, y) = (xy[0], xy[1]);
                let path = parts[nfields - 1].to_string();
                let orig = if kind == b'2' { tokens.next().map(str::to_string) } else { None };
                let conflict = kind == b'u';
                st.files.push(FileChange {
                    path,
                    orig_path: orig,
                    letter: if conflict { "U".into() } else { letter_for(x, y) },
                    x: x.to_string(),
                    y: y.to_string(),
                    untracked: false,
                    conflict,
                });
            }
            b'?' => st.files.push(FileChange {
                path: tok[2..].to_string(),
                orig_path: None,
                letter: "?".into(),
                x: "?".into(),
                y: "?".into(),
                untracked: true,
                conflict: false,
            }),
            _ => {}
        }
    }
    if let Some(gd) = git_dir(repo) {
        st.fetched_at = std::fs::metadata(gd.join("FETCH_HEAD"))
            .and_then(|m| m.modified())
            .ok()
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_secs());
        st.merging = gd.join("MERGE_HEAD").exists() || gd.join("rebase-merge").exists() || gd.join("rebase-apply").exists();
    }
    Ok(st)
}

// ---------------------------------------------------------------- log

#[derive(Debug, Clone, Serialize)]
pub struct Commit {
    pub hash: String,
    pub short: String,
    pub subject: String,
    pub author: String,
    pub email: String,
    pub time: i64,
    pub body: String,
    pub unpushed: bool,
    pub head: bool,
}

pub fn log(repo: &str) -> GResult<Vec<Commit>> {
    let out = match git(repo, &["log", "-n", "8", "--format=%H%x1f%h%x1f%s%x1f%an%x1f%ae%x1f%ct%x1f%B%x1e"]) {
        Ok(o) => o,
        Err(_) => return Ok(vec![]), // e.g. no commits yet
    };
    let has_remote = !git(repo, &["remote"]).unwrap_or_default().trim().is_empty();
    let unpushed: HashSet<String> = if has_remote {
        git(repo, &["rev-list", "-n", "8", "HEAD", "--not", "--remotes"])
            .unwrap_or_default()
            .lines()
            .map(|l| l.trim().to_string())
            .collect()
    } else {
        HashSet::new()
    };
    let mut commits = vec![];
    for (i, rec) in out.split('\x1e').enumerate() {
        let rec = rec.trim_start_matches(['\n', '\r']);
        if rec.is_empty() {
            continue;
        }
        let f: Vec<&str> = rec.splitn(7, '\x1f').collect();
        if f.len() < 7 {
            continue;
        }
        commits.push(Commit {
            hash: f[0].into(),
            short: f[1].into(),
            subject: f[2].into(),
            author: f[3].into(),
            email: f[4].into(),
            time: f[5].parse().unwrap_or(0),
            body: f[6].trim().into(),
            unpushed: unpushed.contains(f[0]),
            head: i == 0,
        });
    }
    Ok(commits)
}

// ---------------------------------------------------------------- branches

#[derive(Debug, Clone, Serialize)]
pub struct LocalBranch {
    pub name: String,
    pub current: bool,
    pub upstream: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct RemoteBranch {
    pub name: String,
    pub short: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct Branches {
    pub local: Vec<LocalBranch>,
    pub remote: Vec<RemoteBranch>,
}

pub fn branches(repo: &str) -> GResult<Branches> {
    let out = git(
        repo,
        &[
            "for-each-ref",
            "--sort=-committerdate",
            "--format=%(refname)%1f%(refname:short)%1f%(HEAD)%1f%(upstream:short)",
            "refs/heads",
            "refs/remotes",
        ],
    )?;
    let mut local = vec![];
    let mut remotes = vec![];
    for line in out.lines() {
        let f: Vec<&str> = line.split('\x1f').collect();
        if f.len() < 4 {
            continue;
        }
        if f[0].starts_with("refs/heads/") {
            local.push(LocalBranch {
                name: f[1].into(),
                current: f[2] == "*",
                upstream: if f[3].is_empty() { None } else { Some(f[3].into()) },
            });
        } else if let Some(rest) = f[0].strip_prefix("refs/remotes/") {
            if rest.ends_with("/HEAD") {
                continue;
            }
            let short = rest.split_once('/').map(|(_, b)| b).unwrap_or(rest);
            remotes.push(RemoteBranch { name: rest.into(), short: short.into() });
        }
    }
    // current branch first, then the rest by recency
    local.sort_by_key(|b| !b.current);
    let names: HashSet<&str> = local.iter().map(|b| b.name.as_str()).collect();
    let remote = remotes.into_iter().filter(|r| !names.contains(r.short.as_str())).collect();
    Ok(Branches { local, remote })
}

pub fn check_repo(path: &str) -> GResult<String> {
    if !Path::new(path).is_dir() {
        return Err(GitError::msg("Not a folder"));
    }
    let top = git(path, &["rev-parse", "--show-toplevel"])
        .map_err(|_| GitError::msg("That folder is not a git repository"))?;
    Ok(top.trim().replace('/', "\\"))
}

// ---------------------------------------------------------------- actions

fn plural(n: u32, word: &str) -> String {
    format!("{n} {word}{}", if n == 1 { "" } else { "s" })
}

fn merge_in_progress(repo: &str) -> bool {
    git_dir(repo).map(|d| d.join("MERGE_HEAD").exists()).unwrap_or(false)
}

pub fn commit(repo: &str, paths: &[String], message: &str) -> GResult<String> {
    let merging = merge_in_progress(repo);
    if paths.is_empty() && !merging {
        return Err(GitError::msg("Nothing selected to commit"));
    }
    let spec = paths.join("\0");
    // `git add` rejects paths that are neither on disk nor in the index (e.g. the old
    // side of a staged rename, or an already-staged deletion), so only add the others.
    let in_index: HashSet<String> = git(repo, &["ls-files", "-z"])?
    .split('\0')
    .filter(|s| !s.is_empty())
    .map(str::to_string)
    .collect();
    let to_add: Vec<&str> = paths
        .iter()
        .filter(|p| in_index.contains(p.as_str()) || Path::new(repo).join(p.replace('/', "\\")).exists())
        .map(String::as_str)
        .collect();
    if !to_add.is_empty() {
        let add_spec = to_add.join("\0");
        run(repo, &["add", "-A", "--pathspec-from-file=-", "--pathspec-file-nul"], Some(add_spec.as_bytes()))?;
    }
    if merging {
        // A merge can't be committed partially: conclude it with everything staged.
        if message.trim().is_empty() {
            run(repo, &["commit", "--no-edit"], None)?;
        } else {
            run(repo, &["commit", "-m", message], None)?;
        }
        return Ok("✓ Merge committed".into());
    }
    run(
        repo,
        &["commit", "-m", message, "--pathspec-from-file=-", "--pathspec-file-nul"],
        Some(spec.as_bytes()),
    )?;
    Ok(format!("✓ Committed {}", plural(paths.len() as u32, "file")))
}

/// Merges `branch` (local or remote-tracking, e.g. "origin/x") into the current branch.
pub fn merge(repo: &str, branch: &str) -> GResult<String> {
    let st = status(repo)?;
    let current = st.branch.ok_or_else(|| GitError::msg("Detached HEAD — check out a branch to merge into"))?;
    if st.files.iter().any(|f| f.conflict) || merge_in_progress(repo) {
        return Err(GitError::msg("A merge is already in progress — finish or abort it first"));
    }
    let before = git(repo, &["rev-parse", "HEAD"]).unwrap_or_default().trim().to_string();
    match run(repo, &["merge", "--no-edit", branch], None) {
        Ok((out, _)) => {
            if out.contains("Already up to date") {
                return Ok(format!("✓ {current} already contains {branch}"));
            }
            let after = git(repo, &["rev-parse", "HEAD"]).unwrap_or_default().trim().to_string();
            let n: u32 = git(repo, &["rev-list", "--count", &format!("{before}..{after}")])
                .ok()
                .and_then(|s| s.trim().parse().ok())
                .unwrap_or(0);
            let how = if out.contains("Fast-forward") { "fast-forward" } else { "merge commit" };
            Ok(format!("✓ Merged {branch} into {current} ({}, {how})", plural(n, "commit")))
        }
        Err(e) => {
            if merge_in_progress(repo) {
                let n = status(repo).map(|s| s.files.iter().filter(|f| f.conflict).count()).unwrap_or(0);
                let m = format!("Merge has {} — resolve in VS Code?", plural(n as u32, "conflict"));
                Err(e.with_kind("conflict", &m))
            } else {
                Err(e)
            }
        }
    }
}

pub fn merge_abort(repo: &str) -> GResult<String> {
    run(repo, &["merge", "--abort"], None)?;
    Ok("↺ Merge aborted".into())
}

fn pick_remote(repo: &str) -> Option<String> {
    let remotes: Vec<String> = git(repo, &["remote"]).ok()?.lines().map(|l| l.trim().to_string()).filter(|l| !l.is_empty()).collect();
    if remotes.iter().any(|r| r == "origin") {
        Some("origin".into())
    } else {
        remotes.into_iter().next()
    }
}

pub fn push(repo: &str) -> GResult<String> {
    let st = status(repo)?;
    let branch = st.branch.clone().ok_or_else(|| GitError::msg("Detached HEAD — check out a branch to push"))?;
    let classify = |e: GitError| {
        let s = e.stderr.to_lowercase();
        if s.contains("rejected") || s.contains("fetch first") || s.contains("non-fast-forward") {
            let m = "Push rejected — pull first".to_string();
            e.with_kind("rejected", &m)
        } else {
            e
        }
    };
    match st.upstream {
        Some(up) => {
            run(repo, &["push"], None).map_err(classify)?;
            if st.ahead == 0 {
                Ok(format!("✓ Everything up to date with {up}"))
            } else {
                Ok(format!("✓ Pushed {} to {up}", plural(st.ahead, "commit")))
            }
        }
        None => {
            let remote = pick_remote(repo).ok_or_else(|| GitError::msg("No remote configured for this repository"))?;
            run(repo, &["push", "-u", &remote, &branch], None).map_err(classify)?;
            Ok(format!("✓ Published {branch} to {remote}/{branch}"))
        }
    }
}

pub fn pull(repo: &str, mode: &str) -> GResult<String> {
    let st = status(repo)?;
    let up = st.upstream.clone().ok_or_else(|| GitError::msg("No upstream branch to pull from"))?;
    let before = git(repo, &["rev-parse", "HEAD"]).unwrap_or_default().trim().to_string();
    let args: &[&str] = match mode {
        "merge" => &["pull", "--no-rebase"],
        "rebase" => &["pull", "--rebase"],
        _ => &["pull", "--ff-only"],
    };
    run(repo, args, None).map_err(|e| {
        let s = e.stderr.to_lowercase();
        if s.contains("not possible to fast-forward")
            || s.contains("diverg")
            || s.contains("conflict")
            || s.contains("unmerged")
            || s.contains("fix them up")
        {
            e.with_kind("needs_merge", "Pull needs a merge — open in VS Code?")
        } else {
            e
        }
    })?;
    let after = git(repo, &["rev-parse", "HEAD"]).unwrap_or_default().trim().to_string();
    if before == after {
        return Ok("✓ Already up to date".into());
    }
    let n: u32 = if before.is_empty() {
        0
    } else {
        git(repo, &["rev-list", "--count", &format!("{before}..{after}")])
            .ok()
            .and_then(|s| s.trim().parse().ok())
            .unwrap_or(0)
    };
    Ok(format!("✓ Pulled {} from {up}", plural(n, "commit")))
}

pub fn fetch(repo: &str) -> GResult<String> {
    run(repo, &["fetch", "--prune"], None)?;
    Ok("✓ Fetched".into())
}

pub fn switch(repo: &str, name: &str, kind: &str) -> GResult<String> {
    match kind {
        "new" => {
            run(repo, &["switch", "-c", name], None)?;
            Ok(format!("✓ Created and switched to {name}"))
        }
        "remote" => {
            run(repo, &["switch", "--track", name], None)?;
            let short = name.split_once('/').map(|(_, b)| b).unwrap_or(name);
            Ok(format!("✓ Switched to {short} (tracking {name})"))
        }
        _ => {
            run(repo, &["switch", name], None)?;
            Ok(format!("✓ Switched to {name}"))
        }
    }
}

fn trash_file(repo: &str, rel: &str) -> GResult<()> {
    let full = Path::new(repo).join(rel.replace('/', "\\"));
    if !full.exists() {
        return Ok(());
    }
    trash::delete(&full).map_err(|e| GitError::msg(format!("Could not move {rel} to the Recycle Bin: {e}")))
}

/// Discards changes. Tracked files are restored from HEAD; files that are new
/// (untracked or newly added) go to the Recycle Bin rather than being deleted.
pub fn discard(repo: &str, files: &[FileChange]) -> GResult<()> {
    let mut restore: Vec<String> = vec![];
    let mut unstage: Vec<String> = vec![];
    let mut to_trash: Vec<String> = vec![];
    for f in files {
        if f.untracked {
            to_trash.push(f.path.clone());
        } else if f.conflict {
            restore.push(f.path.clone());
        } else if f.x == "A" {
            unstage.push(f.path.clone());
            to_trash.push(f.path.clone());
        } else if f.x == "R" || f.x == "C" {
            if let Some(o) = &f.orig_path {
                if f.x == "R" {
                    restore.push(o.clone());
                }
            }
            unstage.push(f.path.clone());
            to_trash.push(f.path.clone());
        } else {
            restore.push(f.path.clone());
        }
    }
    if !unstage.is_empty() {
        let spec = unstage.join("\0");
        run(repo, &["rm", "--cached", "-f", "-q", "--pathspec-from-file=-", "--pathspec-file-nul"], Some(spec.as_bytes()))?;
    }
    if !restore.is_empty() {
        let spec = restore.join("\0");
        run(
            repo,
            &["restore", "--source=HEAD", "--staged", "--worktree", "--pathspec-from-file=-", "--pathspec-file-nul"],
            Some(spec.as_bytes()),
        )?;
    }
    for p in to_trash {
        trash_file(repo, &p)?;
    }
    Ok(())
}

// ---------------------------------------------------------------- garden

/// What the cozy garden (tree + park) is drawn from. All counts are cheap
/// summaries of the repo's own history; nothing leaves the machine.
#[derive(Debug, Clone, Serialize, Default)]
pub struct GardenStats {
    /// Commits reachable from HEAD.
    pub commits: u32,
    /// Local branches.
    pub branches: u32,
    pub tags: u32,
    /// Distinct author emails in the whole history.
    pub authors: u32,
    /// Distinct author emails with a commit in the last 7 days.
    pub authors_week: u32,
    /// Unix times of the user's own commits in the last 60 days (for the streak).
    pub my_recent: Vec<i64>,
    /// The upstream already has a commit of the user's made since `today_start`.
    pub pushed_today: bool,
    /// A tag was created since `today_start`.
    pub tagged_today: bool,
}

/// `today_start` is local midnight as a unix time, supplied by the UI.
pub fn garden(repo: &str, today_start: i64) -> GResult<GardenStats> {
    let mut g = GardenStats::default();
    let me = git(repo, &["config", "user.email"]).unwrap_or_default().trim().to_lowercase();
    let has_head = git(repo, &["rev-parse", "-q", "--verify", "HEAD"]).is_ok();
    if has_head {
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs() as i64)
            .unwrap_or(0);
        let out = git(repo, &["log", "HEAD", "--no-color", "--format=%ae%x09%at"])?;
        let mut all = HashSet::new();
        let mut week = HashSet::new();
        for line in out.lines() {
            let Some((email, at)) = line.split_once('\t') else { continue };
            let email = email.trim().to_lowercase();
            let at: i64 = at.trim().parse().unwrap_or(0);
            g.commits += 1;
            if now - at <= 7 * 86_400 {
                week.insert(email.clone());
            }
            if now - at <= 60 * 86_400 && (me.is_empty() || email == me) {
                g.my_recent.push(at);
            }
            all.insert(email);
        }
        g.authors = all.len() as u32;
        g.authors_week = week.len() as u32;
        if !me.is_empty() && git(repo, &["rev-parse", "-q", "--verify", "@{u}"]).is_ok() {
            // (Filtering here rather than with --since: git parses small "@<unix>" dates loosely.)
            let author = format!("--author={me}");
            let out = git(repo, &["log", "@{u}", "-n", "50", "-i", &author, "--format=%ct"]).unwrap_or_default();
            g.pushed_today = out.lines().any(|t| t.trim().parse::<i64>().map(|ts| ts >= today_start).unwrap_or(false));
        }
    }
    g.branches = git(repo, &["for-each-ref", "--format=x", "refs/heads"]).map(|o| o.lines().count() as u32).unwrap_or(0);
    let tags = git(repo, &["for-each-ref", "--format=%(creatordate:unix)", "refs/tags"]).unwrap_or_default();
    for t in tags.lines() {
        g.tags += 1;
        if t.trim().parse::<i64>().map(|ts| ts >= today_start).unwrap_or(false) {
            g.tagged_today = true;
        }
    }
    Ok(g)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sh(dir: &Path, args: &[&str]) {
        let ok = Command::new("git").args(args).current_dir(dir).creation_flags(CREATE_NO_WINDOW).output().unwrap();
        assert!(ok.status.success(), "git {:?} failed: {}", args, String::from_utf8_lossy(&ok.stderr));
    }

    /// Creates <tmp>/remote.git and a clone <tmp>/work with one pushed commit.
    fn setup(name: &str) -> (PathBuf, String) {
        let base = std::env::temp_dir().join(format!("gitling-test-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        std::fs::create_dir_all(&base).unwrap();
        sh(&base, &["init", "-q", "--bare", "-b", "main", "remote.git"]);
        sh(&base, &["clone", "-q", "remote.git", "work"]);
        let work = base.join("work");
        sh(&work, &["config", "user.name", "Test User"]);
        sh(&work, &["config", "user.email", "t@example.com"]);
        sh(&work, &["config", "core.autocrlf", "false"]);
        std::fs::create_dir_all(work.join("src")).unwrap();
        std::fs::write(work.join("src/a.txt"), "a\n").unwrap();
        std::fs::write(work.join("b.txt"), "b\n").unwrap();
        std::fs::write(work.join("old name.txt"), "rename me\n").unwrap();
        sh(&work, &["add", "-A"]);
        sh(&work, &["commit", "-qm", "init"]);
        sh(&work, &["push", "-q", "-u", "origin", "main"]);
        let w = work.to_string_lossy().into_owned();
        (base, w)
    }

    fn find<'a>(st: &'a Status, p: &str) -> &'a FileChange {
        st.files.iter().find(|f| f.path == p).unwrap_or_else(|| panic!("{p} not in {:?}", st.files))
    }

    #[test]
    fn garden_stats() {
        let (_b, w) = setup("garden");
        let wp = Path::new(&w);
        let g = garden(&w, 0).unwrap();
        assert_eq!((g.commits, g.branches, g.tags, g.authors, g.authors_week), (1, 1, 0, 1, 1));
        assert_eq!(g.my_recent.len(), 1);
        assert!(g.pushed_today, "init commit is on origin/main");
        assert!(!g.tagged_today);
        std::fs::write(wp.join("c.txt"), "c\n").unwrap();
        sh(wp, &["add", "-A"]);
        sh(wp, &["-c", "user.email=friend@example.com", "commit", "-qm", "friend"]);
        sh(wp, &["tag", "-a", "v1", "-m", "v1"]);
        sh(wp, &["branch", "feature"]);
        let g = garden(&w, 0).unwrap();
        assert_eq!((g.commits, g.branches, g.tags, g.authors, g.authors_week), (2, 2, 1, 2, 2));
        assert_eq!(g.my_recent.len(), 1, "only the user's own commits count for the streak");
        assert!(g.tagged_today);
        // A far-future "today" means nothing happened today.
        let g = garden(&w, 4_000_000_000).unwrap();
        assert!(!g.pushed_today && !g.tagged_today);
    }

    #[test]
    fn status_commit_push_flow() {
        let (_b, w) = setup("flow");
        let wp = Path::new(&w);
        std::fs::write(wp.join("src/a.txt"), "changed\n").unwrap();
        std::fs::remove_file(wp.join("b.txt")).unwrap();
        std::fs::write(wp.join("new file.txt"), "n\n").unwrap();
        sh(wp, &["mv", "old name.txt", "new name.txt"]);
        let st = status(&w).unwrap();
        assert_eq!(st.branch.as_deref(), Some("main"));
        assert_eq!(st.upstream.as_deref(), Some("origin/main"));
        assert_eq!(find(&st, "src/a.txt").letter, "M");
        assert_eq!(find(&st, "b.txt").letter, "D");
        assert_eq!(find(&st, "new file.txt").letter, "?");
        let r = find(&st, "new name.txt");
        assert_eq!(r.letter, "R");
        assert_eq!(r.orig_path.as_deref(), Some("old name.txt"));

        // commit everything except the untracked file (rename needs both paths)
        let paths: Vec<String> = ["src/a.txt", "b.txt", "new name.txt", "old name.txt"].iter().map(|s| s.to_string()).collect();
        commit(&w, &paths, "work").unwrap();
        let st = status(&w).unwrap();
        assert_eq!(st.files.len(), 1, "{:?}", st.files);
        assert_eq!(st.ahead, 1);
        let lg = log(&w).unwrap();
        assert_eq!(lg[0].subject, "work");
        assert!(lg[0].unpushed && lg[0].head);
        assert!(!lg[1].unpushed);

        let msg = push(&w).unwrap();
        assert!(msg.contains("Pushed 1 commit"), "{msg}");
        assert_eq!(status(&w).unwrap().ahead, 0);
    }

    #[test]
    fn discard_variants() {
        let (_b, w) = setup("discard");
        let wp = Path::new(&w);
        std::fs::write(wp.join("src/a.txt"), "changed\n").unwrap(); // M
        std::fs::remove_file(wp.join("b.txt")).unwrap(); // D
        std::fs::write(wp.join("added.txt"), "x\n").unwrap();
        sh(wp, &["add", "added.txt"]); // A
        std::fs::write(wp.join("added.txt"), "x2\n").unwrap(); // AM
        sh(wp, &["mv", "old name.txt", "renamed.txt"]); // R
        std::fs::write(wp.join("untracked.txt"), "u\n").unwrap(); // ?
        let st = status(&w).unwrap();
        assert_eq!(find(&st, "added.txt").letter, "A");
        discard(&w, &st.files).unwrap();
        let st = status(&w).unwrap();
        assert!(st.files.is_empty(), "left: {:?}", st.files);
        assert_eq!(std::fs::read_to_string(wp.join("src/a.txt")).unwrap(), "a\n");
        assert!(wp.join("b.txt").exists());
        assert!(wp.join("old name.txt").exists());
        assert!(!wp.join("renamed.txt").exists());
        assert!(!wp.join("untracked.txt").exists());
    }

    #[test]
    fn branches_switch_publish_and_pull() {
        let (base, w) = setup("branch");
        let wp = Path::new(&w);
        // a remote-only branch
        sh(wp, &["push", "-q", "origin", "main:release-1.0"]);
        sh(wp, &["fetch", "-q"]);
        let b = branches(&w).unwrap();
        assert!(b.local.iter().any(|l| l.name == "main" && l.current));
        assert!(b.remote.iter().any(|r| r.name == "origin/release-1.0"));
        assert!(!b.remote.iter().any(|r| r.short == "main"));

        switch(&w, "origin/release-1.0", "remote").unwrap();
        assert_eq!(status(&w).unwrap().upstream.as_deref(), Some("origin/release-1.0"));
        switch(&w, "feature/x", "new").unwrap();
        let st = status(&w).unwrap();
        assert_eq!(st.branch.as_deref(), Some("feature/x"));
        assert!(st.upstream.is_none());
        let msg = push(&w).unwrap();
        assert!(msg.contains("Published feature/x"), "{msg}");
        assert_eq!(status(&w).unwrap().upstream.as_deref(), Some("origin/feature/x"));

        // pull: fast-forward works, divergence reports needs_merge
        switch(&w, "main", "local").unwrap();
        sh(&base, &["clone", "-q", "remote.git", "other"]);
        let other = base.join("other");
        sh(&other, &["config", "user.name", "O"]);
        sh(&other, &["config", "user.email", "o@x"]);
        std::fs::write(other.join("o.txt"), "o\n").unwrap();
        sh(&other, &["add", "-A"]);
        sh(&other, &["commit", "-qm", "other"]);
        sh(&other, &["push", "-q"]);
        let m = pull(&w, "ff-only").unwrap();
        assert!(m.contains("Pulled 1 commit"), "{m}");

        std::fs::write(other.join("o.txt"), "o2\n").unwrap();
        sh(&other, &["commit", "-qam", "other2"]);
        sh(&other, &["push", "-q"]);
        std::fs::write(wp.join("mine.txt"), "m\n").unwrap();
        commit(&w, &["mine.txt".into()], "mine").unwrap();
        let e = pull(&w, "ff-only").unwrap_err();
        assert_eq!(e.kind, "needs_merge", "{e:?}");
        let e = push(&w).unwrap_err();
        assert_eq!(e.kind, "rejected", "{e:?}");
    }

    #[test]
    fn merge_flows() {
        let (_b, w) = setup("merge");
        let wp = Path::new(&w);
        // fast-forward
        switch(&w, "feat", "new").unwrap();
        std::fs::write(wp.join("f.txt"), "f\n").unwrap();
        commit(&w, &["f.txt".into()], "feat work").unwrap();
        switch(&w, "main", "local").unwrap();
        let m = merge(&w, "feat").unwrap();
        assert!(m.contains("Merged feat into main") && m.contains("fast-forward"), "{m}");
        assert!(merge(&w, "feat").unwrap().contains("already contains"));

        // true merge commit
        switch(&w, "feat2", "new").unwrap();
        std::fs::write(wp.join("g.txt"), "g\n").unwrap();
        commit(&w, &["g.txt".into()], "feat2 work").unwrap();
        switch(&w, "main", "local").unwrap();
        std::fs::write(wp.join("h.txt"), "h\n").unwrap();
        commit(&w, &["h.txt".into()], "main work").unwrap();
        let m = merge(&w, "feat2").unwrap();
        assert!(m.contains("merge commit"), "{m}");

        // conflict -> abort
        switch(&w, "clash", "new").unwrap();
        std::fs::write(wp.join("b.txt"), "theirs\n").unwrap();
        commit(&w, &["b.txt".into()], "theirs").unwrap();
        switch(&w, "main", "local").unwrap();
        std::fs::write(wp.join("b.txt"), "ours\n").unwrap();
        commit(&w, &["b.txt".into()], "ours").unwrap();
        let e = merge(&w, "clash").unwrap_err();
        assert_eq!(e.kind, "conflict", "{e:?}");
        let st = status(&w).unwrap();
        assert!(st.merging && find(&st, "b.txt").conflict);
        merge_abort(&w).unwrap();
        let st = status(&w).unwrap();
        assert!(!st.merging && st.files.is_empty(), "{:?}", st.files);

        // conflict -> resolve -> commit concludes the merge
        merge(&w, "clash").unwrap_err();
        std::fs::write(wp.join("b.txt"), "resolved\n").unwrap();
        let msg = commit(&w, &["b.txt".into()], "").unwrap();
        assert!(msg.contains("Merge committed"), "{msg}");
        let st = status(&w).unwrap();
        assert!(!st.merging && st.files.is_empty());
        assert!(log(&w).unwrap()[0].subject.starts_with("Merge branch 'clash'"));
    }
}

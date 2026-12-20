//! Finding Ansible and, when the user asks, installing it.
//!
//! Apps launched from Finder or a desktop menu get a minimal `PATH` that often
//! misses Homebrew (`/opt/homebrew/bin`) and pipx (`~/.local/bin`), so every
//! Ansible-related command in the app goes through [`command`], which searches
//! those places too.

use serde::Serialize;
use std::ffi::{OsStr, OsString};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::{AppHandle, Emitter};
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::Command;

/// Tauri event carrying one line of installer output.
pub const LOG_EVENT: &str = "ansible-setup://log";

const MANUAL_HINT: &str = "brew install ansible   (macOS)\npipx install ansible-core   (macOS / Linux)";

static INSTALLING: AtomicBool = AtomicBool::new(false);

/// Where GUI-launched apps usually can't see programs installed by the user.
fn extra_dirs() -> Vec<PathBuf> {
    let mut dirs = vec![
        PathBuf::from("/opt/homebrew/bin"),
        PathBuf::from("/usr/local/bin"),
        PathBuf::from("/home/linuxbrew/.linuxbrew/bin"),
    ];
    if let Some(home) = std::env::var_os("HOME") {
        dirs.push(Path::new(&home).join(".local/bin"));
    }
    dirs
}

/// The inherited `PATH` followed by the extra directories not already on it.
pub fn search_path() -> OsString {
    let mut paths: Vec<PathBuf> = std::env::var_os("PATH")
        .map(|p| std::env::split_paths(&p).collect())
        .unwrap_or_default();
    for dir in extra_dirs() {
        if !paths.contains(&dir) {
            paths.push(dir);
        }
    }
    std::env::join_paths(paths)
        .unwrap_or_else(|_| std::env::var_os("PATH").unwrap_or_default())
}

fn is_executable(path: &Path) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        path.metadata()
            .map(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
            .unwrap_or(false)
    }
    #[cfg(not(unix))]
    {
        path.is_file()
    }
}

/// First executable called `name` in the `PATH`-style list `search`.
pub fn find_program(name: &str, search: &OsStr) -> Option<PathBuf> {
    std::env::split_paths(search)
        .map(|dir| dir.join(name))
        .find(|candidate| is_executable(candidate))
}

/// A command for `name` that resolves it, and anything it spawns, through
/// [`search_path`].
pub fn command(name: &str) -> Command {
    let search = search_path();
    let program = find_program(name, &search).unwrap_or_else(|| PathBuf::from(name));
    let mut cmd = Command::new(program);
    cmd.env("PATH", search);
    cmd
}

/// What the setup dialog needs to know.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AnsibleStatus {
    pub installed: bool,
    pub version: Option<String>,
    pub path: Option<String>,
    /// The command "Install for me" would run, or `None` when this machine has
    /// no installer we can drive (for example macOS without Homebrew).
    pub install_command: Option<String>,
    /// Commands to run by hand.
    pub manual_hint: String,
}

pub async fn status() -> AnsibleStatus {
    let search = search_path();
    let path = find_program("ansible-playbook", &search);
    let version = match &path {
        Some(_) => version_line().await,
        None => None,
    };
    let install_command = plan_install(std::env::consts::OS, |p| {
        find_program(p, &search).is_some()
    })
    .map(|plan| plan.display());
    AnsibleStatus {
        installed: path.is_some() && version.is_some(),
        version,
        path: path.map(|p| p.display().to_string()),
        install_command,
        manual_hint: MANUAL_HINT.to_string(),
    }
}

/// `ansible-playbook [core 2.17.1]`, or `None` if it does not run.
async fn version_line() -> Option<String> {
    let output = command("ansible-playbook")
        .arg("--version")
        .stdin(Stdio::null())
        .output()
        .await
        .ok()?;
    if !output.status.success() {
        return None;
    }
    String::from_utf8_lossy(&output.stdout)
        .lines()
        .next()
        .map(|l| l.trim().to_string())
}

#[derive(Debug, PartialEq, Eq)]
pub struct InstallPlan {
    pub program: String,
    pub args: Vec<String>,
}

impl InstallPlan {
    fn new(program: &str, args: &[&str]) -> Self {
        Self {
            program: program.to_string(),
            args: args.iter().map(|a| a.to_string()).collect(),
        }
    }

    pub fn display(&self) -> String {
        std::iter::once(self.program.as_str())
            .chain(self.args.iter().map(String::as_str))
            .collect::<Vec<_>>()
            .join(" ")
    }
}

/// Pick the install command for `os`, given which programs exist.
///
/// macOS uses Homebrew. Linux prefers the system package manager through
/// `pkexec` (a graphical password prompt) and falls back to pipx, which needs
/// no root. Returns `None` when nothing suitable is available.
pub fn plan_install(os: &str, has: impl Fn(&str) -> bool) -> Option<InstallPlan> {
    match os {
        "macos" => has("brew").then(|| InstallPlan::new("brew", &["install", "ansible"])),
        "linux" => {
            if has("pkexec") {
                if has("apt-get") {
                    return Some(InstallPlan::new(
                        "pkexec",
                        &["apt-get", "install", "-y", "ansible-core"],
                    ));
                }
                if has("dnf") {
                    return Some(InstallPlan::new(
                        "pkexec",
                        &["dnf", "install", "-y", "ansible-core"],
                    ));
                }
                if has("pacman") {
                    return Some(InstallPlan::new(
                        "pkexec",
                        &["pacman", "-S", "--noconfirm", "ansible-core"],
                    ));
                }
            }
            has("pipx").then(|| InstallPlan::new("pipx", &["install", "ansible-core"]))
        }
        _ => None,
    }
}

/// Run the install plan, streaming its output as [`LOG_EVENT`] events, then
/// re-check. Only ever called from the "Install for me" button.
pub async fn install(app: &AppHandle) -> Result<AnsibleStatus, String> {
    if INSTALLING.swap(true, Ordering::SeqCst) {
        return Err("An install is already running".to_string());
    }
    let result = run_install(app).await;
    INSTALLING.store(false, Ordering::SeqCst);
    result
}

async fn run_install(app: &AppHandle) -> Result<AnsibleStatus, String> {
    let search = search_path();
    let plan = plan_install(std::env::consts::OS, |p| find_program(p, &search).is_some())
        .ok_or_else(|| {
            "No supported installer found on this machine. Install Ansible by hand with one of the commands shown."
                .to_string()
        })?;
    let _ = app.emit(LOG_EVENT, format!("$ {}", plan.display()));

    let mut child = command(&plan.program)
        .args(&plan.args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("Could not start {}: {e}", plan.program))?;

    let stdout = child.stdout.take().ok_or("no stdout")?;
    let stderr = child.stderr.take().ok_or("no stderr")?;
    let out_app = app.clone();
    let err_app = app.clone();
    let out = tokio::spawn(async move {
        let mut lines = BufReader::new(stdout).lines();
        while let Ok(Some(line)) = lines.next_line().await {
            let _ = out_app.emit(LOG_EVENT, line);
        }
    });
    let err = tokio::spawn(async move {
        let mut lines = BufReader::new(stderr).lines();
        while let Ok(Some(line)) = lines.next_line().await {
            let _ = err_app.emit(LOG_EVENT, line);
        }
    });

    let exit = child.wait().await.map_err(|e| e.to_string())?;
    let _ = tokio::join!(out, err);
    if !exit.success() {
        return Err(match exit.code() {
            Some(code) => format!("The installer exited with code {code}. See the output above."),
            None => "The installer was interrupted.".to_string(),
        });
    }
    let status = status().await;
    if status.installed {
        Ok(status)
    } else {
        Err("The installer finished but ansible-playbook still does not run. Open a new terminal and check `ansible-playbook --version`.".to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn has_only<'a>(names: &'a [&'a str]) -> impl Fn(&str) -> bool + 'a {
        move |p| names.contains(&p)
    }

    #[test]
    fn macos_uses_homebrew_only() {
        let plan = plan_install("macos", has_only(&["brew"])).unwrap();
        assert_eq!(plan.display(), "brew install ansible");
        assert!(plan_install("macos", has_only(&["pipx"])).is_none());
    }

    #[test]
    fn linux_prefers_system_package_manager_through_pkexec() {
        let plan = plan_install("linux", has_only(&["pkexec", "apt-get", "pipx"])).unwrap();
        assert_eq!(plan.display(), "pkexec apt-get install -y ansible-core");
        let plan = plan_install("linux", has_only(&["pkexec", "dnf"])).unwrap();
        assert_eq!(plan.display(), "pkexec dnf install -y ansible-core");
        let plan = plan_install("linux", has_only(&["pkexec", "pacman"])).unwrap();
        assert_eq!(plan.display(), "pkexec pacman -S --noconfirm ansible-core");
    }

    #[test]
    fn linux_falls_back_to_pipx_without_pkexec() {
        let plan = plan_install("linux", has_only(&["apt-get", "pipx"])).unwrap();
        assert_eq!(plan.display(), "pipx install ansible-core");
        assert!(plan_install("linux", has_only(&["apt-get"])).is_none());
    }

    #[test]
    fn other_platforms_have_no_installer() {
        assert!(plan_install("windows", has_only(&["brew", "pipx"])).is_none());
    }

    #[test]
    fn search_path_keeps_the_inherited_path_first() {
        let inherited = std::env::var_os("PATH").unwrap_or_default();
        let joined = search_path();
        let parts: Vec<PathBuf> = std::env::split_paths(&joined).collect();
        let first_inherited = std::env::split_paths(&inherited).next();
        assert_eq!(parts.first(), first_inherited.as_ref());
        assert!(parts.contains(&PathBuf::from("/opt/homebrew/bin")));
    }

    #[cfg(unix)]
    #[test]
    fn find_program_needs_an_executable_file() {
        use std::os::unix::fs::PermissionsExt;
        let dir = std::env::temp_dir().join(format!("rdm-find-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let tool = dir.join("fake-tool");
        std::fs::write(&tool, "#!/bin/sh\n").unwrap();
        let search = std::env::join_paths([&dir]).unwrap();

        std::fs::set_permissions(&tool, std::fs::Permissions::from_mode(0o644)).unwrap();
        assert!(find_program("fake-tool", &search).is_none());

        std::fs::set_permissions(&tool, std::fs::Permissions::from_mode(0o755)).unwrap();
        assert_eq!(find_program("fake-tool", &search), Some(tool));
        assert!(find_program("missing-tool", &search).is_none());
        let _ = std::fs::remove_dir_all(&dir);
    }
}

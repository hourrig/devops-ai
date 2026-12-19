//! Copies a local project folder to a rental's VM and back, with `rsync` over
//! the rental's SSH key. Used for rentals started from a local folder.

use crate::rentals::{self, LocalProjectSelection};
use crate::ssh;
use serde::Serialize;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Emitter};
use tokio::process::Command;

/// Dependency and cache folders that are large, rebuildable, and not worth
/// moving over the network in either direction.
const EXCLUDES: &[&str] = &[
    "node_modules",
    ".venv",
    "__pycache__",
    ".gradle",
    "Pods",
    ".dart_tool",
    ".DS_Store",
];

/// How many changed files `preview_back` lists before truncating.
const PREVIEW_LIMIT: usize = 100;

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct SyncPreview {
    pub changed: usize,
    pub files: Vec<String>,
    pub truncated: bool,
}

/// Where the project lives on the VM: next to where cloned repos go.
pub fn remote_dir(vm_user: &str, project: &LocalProjectSelection) -> String {
    format!("/home/{vm_user}/Documents/Projects/{}", dir_name(project))
}

/// The folder name used on the VM — the project's name restricted to safe
/// path characters.
pub fn dir_name(project: &LocalProjectSelection) -> String {
    let cleaned: String = project
        .name
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-') {
                c
            } else {
                '_'
            }
        })
        .collect();
    let trimmed = cleaned.trim_matches('.');
    if trimmed.is_empty() {
        "project".to_string()
    } else {
        trimmed.to_string()
    }
}

/// A `0600` copy of the rental's key in the system temp dir. Unlike the
/// app-data copy this path never contains spaces, which `rsync -e` needs.
struct TempKey(PathBuf);

impl TempKey {
    fn create(rental_id: &str) -> Result<Self, String> {
        let pem = ssh::load_private_key(rental_id)?;
        let path = std::env::temp_dir().join(format!("rdm-sync-{rental_id}.pem"));
        std::fs::write(&path, pem).map_err(|e| e.to_string())?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600))
                .map_err(|e| e.to_string())?;
        }
        Ok(Self(path))
    }

    fn ssh_command(&self) -> String {
        format!(
            "ssh -i {} -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o BatchMode=yes -o ConnectTimeout=15",
            self.0.display()
        )
    }
}

impl Drop for TempKey {
    fn drop(&mut self) {
        ssh::remove_key_file(&self.0);
    }
}

async fn run(mut command: Command, what: &str) -> Result<String, String> {
    let output = command.output().await.map_err(|e| {
        if e.kind() == std::io::ErrorKind::NotFound {
            format!("{what}: rsync/ssh is not installed on this machine")
        } else {
            format!("{what}: {e}")
        }
    })?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        let detail = stderr.trim();
        return Err(format!(
            "{what} failed{}",
            if detail.is_empty() {
                String::new()
            } else {
                format!(": {detail}")
            }
        ));
    }
    Ok(String::from_utf8_lossy(&output.stdout).into_owned())
}

fn rsync_command(key: &TempKey, extra: &[&str], from: &str, to: &str) -> Command {
    let mut cmd = Command::new("rsync");
    cmd.arg("-az").arg("-e").arg(key.ssh_command());
    for pattern in EXCLUDES {
        cmd.arg("--exclude").arg(pattern);
    }
    cmd.args(extra).arg(from).arg(to);
    cmd
}

fn local_source(project: &LocalProjectSelection) -> Result<String, String> {
    let path = Path::new(&project.path);
    if !path.is_dir() {
        return Err(format!("The local folder {} no longer exists", project.path));
    }
    // A trailing slash makes rsync copy the folder's contents, not the folder.
    Ok(format!("{}/", project.path.trim_end_matches('/')))
}

async fn log(app: &AppHandle, rental_id: &str, line: String) {
    let _ = app.emit(&format!("rental://{rental_id}/log"), &line);
    rentals::append_log_line(app, rental_id, line).await;
}

/// Copies the local folder onto the VM. Called once provisioning has created
/// the VM user, so the files end up owned by it.
pub async fn copy_up(
    app: &AppHandle,
    rental_id: &str,
    host: &str,
    vm_user: &str,
    project: &LocalProjectSelection,
) -> Result<(), String> {
    let source = local_source(project)?;
    let key = TempKey::create(rental_id)?;
    let remote = remote_dir(vm_user, project);
    let target = format!("{vm_user}@{host}");

    log(app, rental_id, format!("Copying {} to {remote}", project.path)).await;

    let mut mkdir = Command::new("ssh");
    mkdir
        .args(key.ssh_command().split(' ').skip(1))
        .arg(&target)
        .arg(format!("mkdir -p '{remote}'"));
    run(mkdir, "Preparing the project folder on the VM").await?;

    run(
        rsync_command(&key, &[], &source, &format!("{target}:{remote}/")),
        "Copying the project folder to the VM",
    )
    .await?;

    log(app, rental_id, "Project folder copied".to_string()).await;
    Ok(())
}

/// Lists the files `copy_back` would write into the local folder. `--update`
/// means a local file that is newer than the VM's copy is left alone.
pub async fn preview_back(
    rental_id: &str,
    host: &str,
    vm_user: &str,
    project: &LocalProjectSelection,
) -> Result<SyncPreview, String> {
    let key = TempKey::create(rental_id)?;
    let source = format!("{vm_user}@{host}:{}/", remote_dir(vm_user, project));
    let dest = local_source(project)?;

    let out = run(
        rsync_command(&key, &["--update", "--dry-run", "--itemize-changes"], &source, &dest),
        "Checking the VM for changes",
    )
    .await?;

    let files: Vec<String> = out
        .lines()
        // Itemized file transfers start with `>f` (received file).
        .filter(|l| l.starts_with(">f"))
        .filter_map(|l| l.split_once(' ').map(|(_, name)| name.trim().to_string()))
        .collect();
    Ok(SyncPreview {
        changed: files.len(),
        truncated: files.len() > PREVIEW_LIMIT,
        files: files.into_iter().take(PREVIEW_LIMIT).collect(),
    })
}

/// Copies the VM's version of the project back into the local folder.
pub async fn copy_back(
    app: &AppHandle,
    rental_id: &str,
    host: &str,
    vm_user: &str,
    project: &LocalProjectSelection,
) -> Result<(), String> {
    let key = TempKey::create(rental_id)?;
    let source = format!("{vm_user}@{host}:{}/", remote_dir(vm_user, project));
    let dest = local_source(project)?;

    log(app, rental_id, format!("Copying changes back to {}", project.path)).await;
    run(
        rsync_command(&key, &["--update"], &source, &dest),
        "Copying changes back to your local folder",
    )
    .await?;
    log(app, rental_id, "Changes copied back".to_string()).await;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn project(name: &str) -> LocalProjectSelection {
        LocalProjectSelection {
            path: "/x".to_string(),
            name: name.to_string(),
        }
    }

    #[test]
    fn dir_name_keeps_safe_characters() {
        assert_eq!(dir_name(&project("my-app_2.0")), "my-app_2.0");
    }

    #[test]
    fn dir_name_replaces_unsafe_characters() {
        assert_eq!(dir_name(&project("my app/../x'; rm")), "my_app_.._x___rm");
        assert_eq!(dir_name(&project("..")), "project");
        assert_eq!(dir_name(&project("")), "project");
    }

    #[test]
    fn remote_dir_sits_with_cloned_repos() {
        assert_eq!(
            remote_dir("dev", &project("trainer")),
            "/home/dev/Documents/Projects/trainer"
        );
    }
}

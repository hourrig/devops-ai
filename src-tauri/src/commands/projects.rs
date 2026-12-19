use crate::commands::github::ProjectDetection;
use crate::project_kind;
use crate::rentals;
use crate::sync::{self, SyncPreview};
use crate::toolchain;
use std::collections::HashMap;
use std::path::Path;
use tauri::AppHandle;

/// Classifies a local folder and detects its toolchain from the same marker
/// files `detect_github_project` fetches from GitHub.
#[tauri::command]
pub async fn detect_local_project(path: String) -> Result<ProjectDetection, String> {
    let root = Path::new(&path);
    if !root.is_dir() {
        return Err(format!("{path} is not a folder"));
    }
    let files: HashMap<&str, String> = project_kind::MARKER_FILES
        .iter()
        .chain(toolchain::TOOLCHAIN_FILES)
        .copied()
        .filter_map(|name| {
            std::fs::read_to_string(root.join(name))
                .ok()
                .map(|text| (name, text))
        })
        .collect();
    let kind = project_kind::classify(&files);
    Ok(ProjectDetection {
        kind,
        tools: toolchain::detect(&files, kind),
    })
}

/// The pieces of a live local-folder rental the copy-back needs.
async fn sync_target(
    app: &AppHandle,
    id: &str,
) -> Result<(String, String, rentals::LocalProjectSelection), String> {
    let record = rentals::get_record(app, id)
        .await
        .ok_or_else(|| format!("No rental with id {id}"))?;
    let project = record
        .local_project
        .ok_or_else(|| "This rental was not started from a local folder".to_string())?;
    let host = record
        .public_ip
        .ok_or_else(|| "This rental has no public address yet".to_string())?;
    Ok((host, record.vm_username, project))
}

/// Lists what copying the VM's changes back would write locally.
#[tauri::command]
pub async fn preview_local_sync_back(app: AppHandle, id: String) -> Result<SyncPreview, String> {
    let (host, user, project) = sync_target(&app, &id).await?;
    sync::preview_back(&id, &host, &user, &project).await
}

/// Copies the VM's version of the project back into the local folder.
#[tauri::command]
pub async fn sync_local_project_back(app: AppHandle, id: String) -> Result<(), String> {
    let (host, user, project) = sync_target(&app, &id).await?;
    sync::copy_back(&app, &id, &host, &user, &project).await
}

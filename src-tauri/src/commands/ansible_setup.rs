use crate::ansible::setup::{self, AnsibleStatus};
use tauri::AppHandle;

/// Whether Ansible runs on this machine, and how the app could install it.
#[tauri::command]
pub async fn check_ansible() -> AnsibleStatus {
    setup::status().await
}

/// Install Ansible with the platform installer. Output streams as
/// `ansible-setup://log` events. Only called from the user's click.
#[tauri::command]
pub async fn install_ansible(app: AppHandle) -> Result<AnsibleStatus, String> {
    setup::install(&app).await
}

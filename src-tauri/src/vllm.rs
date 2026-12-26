//! vLLM on GPU rentals: input validation, the saved Hugging Face token, and
//! control of the `rdm-vllm` systemd service on the VM.
//!
//! The service itself is installed by the Ansible playbook (see
//! `ansible::vllm_tasks`) and listens on the VM's `127.0.0.1:8000`; the SSH
//! tunnel (`ssh::tunnel`) makes it reachable on the user's computer.

use crate::aws;
use crate::rentals;
use crate::ssh;
use crate::ssh::tunnel;
use serde::{Deserialize, Serialize};
use tauri::AppHandle;

/// vLLM's port on the VM, and the port the app tries first on the user's side.
pub const VLLM_PORT: u16 = 8000;
/// noVNC's websockify port on the VM, and the preferred local port.
pub const DESKTOP_PORT: u16 = 6080;

pub const MIN_TIME_LIMIT_MINUTES: u32 = 15;
pub const MAX_TIME_LIMIT_MINUTES: u32 = 24 * 60;

const HF_KEYRING_SERVICE: &str = "com.paragdulam.remotedevmachine.huggingface";
const HF_KEYRING_USER: &str = "default";

/// The user account the app controls the VM as. The rental's key is imported
/// for it and it has passwordless sudo.
const CONTROL_USER: &str = "ubuntu";

/// Checks a Hugging Face model id (`org/name`, or a bare name) before it is
/// written into a systemd unit. Only the characters hub ids use are allowed,
/// so nothing can break out of the `ExecStart` line.
pub fn validate_model(model: &str) -> Result<(), String> {
    let invalid = || {
        "Enter a Hugging Face model id such as Qwen/Qwen2.5-1.5B-Instruct (letters, digits, \
         '.', '-', '_' and at most one '/')"
            .to_string()
    };
    if model.is_empty() || model.len() > 96 {
        return Err(invalid());
    }
    if model.matches('/').count() > 1 || model.contains("..") {
        return Err(invalid());
    }
    if model.starts_with(['.', '-', '/']) || model.ends_with(['/', '.']) {
        return Err(invalid());
    }
    if !model
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_' | '/'))
    {
        return Err(invalid());
    }
    Ok(())
}

/// The one video model the app can deploy, and the only hardware it has been
/// tried on.
pub const VIDEO_MODEL: &str = "Wan-AI/Wan2.2-TI2V-5B-Diffusers";
pub const VIDEO_FLAVOR: &str = "l40sx1";

/// How a model has to be served.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ModelKind {
    /// Plain vLLM, answering chat requests.
    Chat,
    /// vLLM-Omni (`--omni`), answering chat requests.
    Omni,
    /// vLLM-Omni (`--omni`), making videos.
    Video,
}

/// Picks how to serve a model from the task Hugging Face lists for it, or says
/// why the server can't run it. Models without a task get the benefit of the
/// doubt.
pub fn model_kind(model: &str, task: Option<&str>) -> Result<ModelKind, String> {
    if model == VIDEO_MODEL {
        return Ok(ModelKind::Video);
    }
    match task {
        None | Some("text-generation") | Some("image-text-to-text") => Ok(ModelKind::Chat),
        Some("any-to-any") => Ok(ModelKind::Omni),
        Some(task) => Err(format!("The server can't run {task} models yet: {model}")),
    }
}

pub fn validate_hf_token(token: &str) -> Result<(), String> {
    if token.len() < 8
        || token.len() > 200
        || !token
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-'))
    {
        return Err("That doesn't look like a Hugging Face access token (hf_…)".to_string());
    }
    Ok(())
}

pub fn validate_time_limit(minutes: u32) -> Result<(), String> {
    if (MIN_TIME_LIMIT_MINUTES..=MAX_TIME_LIMIT_MINUTES).contains(&minutes) {
        Ok(())
    } else {
        Err(format!(
            "The time limit must be between {MIN_TIME_LIMIT_MINUTES} minutes and {} hours",
            MAX_TIME_LIMIT_MINUTES / 60
        ))
    }
}

pub fn validate_volume(gb: i32) -> Result<(), String> {
    if (aws::instance::GPU_MIN_VOLUME_GB..=aws::instance::GPU_MAX_VOLUME_GB).contains(&gb) {
        Ok(())
    } else {
        Err(format!(
            "The disk size must be between {} and {} GB",
            aws::instance::GPU_MIN_VOLUME_GB,
            aws::instance::GPU_MAX_VOLUME_GB
        ))
    }
}

/// What the user chose for a GPU rental, sent with `start_rental`.
#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GpuRentalRequest {
    pub model: String,
    /// What the model does, as Hugging Face lists it.
    #[serde(default)]
    pub task: Option<String>,
    pub time_limit_minutes: u32,
    pub volume_gb: i32,
    /// A token typed for this rental.
    #[serde(default)]
    pub hf_token: Option<String>,
    /// Use the token saved in the OS keyring instead.
    #[serde(default)]
    pub use_saved_token: bool,
    /// Save `hf_token` in the OS keyring for next time.
    #[serde(default)]
    pub remember_token: bool,
}

impl GpuRentalRequest {
    pub fn validate(&self) -> Result<(), String> {
        validate_model(&self.model)?;
        validate_time_limit(self.time_limit_minutes)?;
        validate_volume(self.volume_gb)?;
        if let Some(token) = &self.hf_token {
            validate_hf_token(token)?;
        }
        Ok(())
    }

    /// The token to give the VM, if any. Never logged.
    pub fn resolve_token(&self) -> Result<Option<String>, String> {
        if let Some(token) = &self.hf_token {
            if self.remember_token {
                save_token(token)?;
            }
            return Ok(Some(token.clone()));
        }
        if self.use_saved_token {
            return load_token()
                .map(Some)
                .ok_or_else(|| "No saved Hugging Face token was found".to_string());
        }
        Ok(None)
    }
}

fn token_entry() -> Result<keyring::Entry, String> {
    keyring::Entry::new(HF_KEYRING_SERVICE, HF_KEYRING_USER).map_err(|e| e.to_string())
}

pub fn save_token(token: &str) -> Result<(), String> {
    token_entry()?.set_password(token).map_err(|e| e.to_string())
}

pub fn load_token() -> Option<String> {
    token_entry().ok()?.get_password().ok()
}

pub fn has_saved_token() -> bool {
    load_token().is_some()
}

pub fn forget_token() {
    if let Ok(entry) = token_entry() {
        let _ = entry.delete_credential();
    }
}

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum VllmState {
    /// The service is up but the model isn't answering yet: downloading
    /// weights or loading them onto the GPU.
    Starting,
    Ready,
    Stopped,
    Failed,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VllmStatus {
    pub state: VllmState,
    /// `http://localhost:<port>` on the user's computer.
    pub url: Option<String>,
    pub context_length: Option<u64>,
}

/// Maps `systemctl is-active rdm-vllm` output to a state, given whether the
/// model API answered.
pub fn state_from_systemd(api_answers: bool, is_active_output: &str) -> VllmState {
    if api_answers {
        return VllmState::Ready;
    }
    match is_active_output.trim() {
        "active" | "activating" | "reloading" => VllmState::Starting,
        "failed" => VllmState::Failed,
        _ => VllmState::Stopped,
    }
}

#[derive(Debug, Clone, Copy, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum VllmAction {
    Start,
    Stop,
    Restart,
}

impl VllmAction {
    fn verb(self) -> &'static str {
        match self {
            VllmAction::Start => "start",
            VllmAction::Stop => "stop",
            VllmAction::Restart => "restart",
        }
    }
}

async fn control_target(app: &AppHandle, id: &str) -> Result<(String, String), String> {
    let record = rentals::get_record(app, id)
        .await
        .ok_or_else(|| format!("No rental with id {id}"))?;
    if record.gpu.is_none() {
        return Err("This rental has no vLLM server".to_string());
    }
    let host = record
        .public_ip
        .ok_or_else(|| "The rental has no public IP yet".to_string())?;
    Ok((host, ssh::load_private_key(id)?))
}

pub async fn status(app: &AppHandle, id: &str) -> Result<VllmStatus, String> {
    let (host, key) = control_target(app, id).await?;
    let local = tunnel::ports(app, id)
        .await
        .and_then(|ports| ports.into_iter().find(|p| p.remote == VLLM_PORT))
        .map(|p| p.local);

    let models = match local {
        Some(port) => served_models(&format!("http://127.0.0.1:{port}"), None).await,
        None => None,
    };
    let api_answers = models.is_some();
    let output = if api_answers {
        String::new()
    } else {
        ssh::exec(&host, CONTROL_USER, &key, "systemctl is-active rdm-vllm")
            .await
            .map(|(_, out)| out)
            .unwrap_or_default()
    };
    Ok(VllmStatus {
        state: state_from_systemd(api_answers, &output),
        url: local.map(|p| format!("http://localhost:{p}")),
        context_length: models.as_ref().and_then(context_length),
    })
}

/// The server's `/v1/models` reply, or None if it isn't answering.
pub async fn served_models(base: &str, token: Option<&str>) -> Option<serde_json::Value> {
    let mut request = reqwest::Client::new()
        .get(format!("{base}/v1/models"))
        .timeout(std::time::Duration::from_secs(4));
    if let Some(token) = token {
        request = request.bearer_auth(token);
    }
    let response = request.send().await.ok()?;
    if !response.status().is_success() {
        return None;
    }
    Some(response.json().await.unwrap_or_default())
}

/// The longest context the server accepts, which vLLM sizes to the GPU.
pub fn context_length(models: &serde_json::Value) -> Option<u64> {
    models["data"][0]["max_model_len"].as_u64()
}

pub async fn control(app: &AppHandle, id: &str, action: VllmAction) -> Result<(), String> {
    let (host, key) = control_target(app, id).await?;
    let (code, output) = ssh::exec(
        &host,
        CONTROL_USER,
        &key,
        &format!("sudo systemctl {} rdm-vllm", action.verb()),
    )
    .await?;
    if code == 0 {
        Ok(())
    } else {
        Err(format!("Could not {} vLLM: {}", action.verb(), output.trim()))
    }
}

/// The last `lines` lines of the service's journal.
pub async fn logs(app: &AppHandle, id: &str, lines: u32) -> Result<String, String> {
    let (host, key) = control_target(app, id).await?;
    let lines = lines.clamp(10, 1000);
    let (_, output) = ssh::exec(
        &host,
        CONTROL_USER,
        &key,
        &format!("sudo journalctl -u rdm-vllm -n {lines} --no-pager -o cat"),
    )
    .await?;
    Ok(output)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn picks_how_to_serve_a_model() {
        assert_eq!(model_kind("org/m", None), Ok(ModelKind::Chat));
        assert_eq!(model_kind("org/m", Some("any-to-any")), Ok(ModelKind::Omni));
        assert_eq!(
            model_kind(VIDEO_MODEL, Some("text-to-video")),
            Ok(ModelKind::Video)
        );
        assert!(model_kind("org/m", Some("text-to-video")).is_err());
        let models = serde_json::json!({"data": [{"max_model_len": 98432}]});
        assert_eq!(context_length(&models), Some(98432));
    }

    #[test]
    fn accepts_hub_model_ids() {
        for ok in [
            "Qwen/Qwen2.5-1.5B-Instruct",
            "meta-llama/Llama-3.2-1B-Instruct",
            "gpt2",
            "mistralai/Mistral-7B-v0.3",
        ] {
            assert!(validate_model(ok).is_ok(), "{ok}");
        }
    }

    #[test]
    fn rejects_anything_that_could_reach_the_unit_file() {
        for bad in [
            "",
            "a b",
            "model; rm -rf /",
            "org/name/extra",
            "../etc/passwd",
            "-flag",
            "/abs",
            "name\nExecStart=/bin/sh",
            "model$(id)",
            "org/name/",
            "x".repeat(97).as_str(),
        ] {
            assert!(validate_model(bad).is_err(), "{bad:?}");
        }
    }

    #[test]
    fn token_must_look_like_a_hugging_face_token() {
        assert!(validate_hf_token("hf_AbCdEfGhIjKlMnOp").is_ok());
        assert!(validate_hf_token("short").is_err());
        assert!(validate_hf_token("hf_abc def").is_err());
        assert!(validate_hf_token("hf_abc\nHF_HOME=/x").is_err());
    }

    #[test]
    fn time_limit_and_volume_are_bounded() {
        assert!(validate_time_limit(120).is_ok());
        assert!(validate_time_limit(5).is_err());
        assert!(validate_time_limit(24 * 60 + 1).is_err());
        assert!(validate_volume(200).is_ok());
        assert!(validate_volume(50).is_err());
        assert!(validate_volume(5000).is_err());
    }

    #[test]
    fn maps_service_state_to_ui_state() {
        assert_eq!(state_from_systemd(true, ""), VllmState::Ready);
        assert_eq!(state_from_systemd(false, "active\n"), VllmState::Starting);
        assert_eq!(state_from_systemd(false, "activating"), VllmState::Starting);
        assert_eq!(state_from_systemd(false, "failed"), VllmState::Failed);
        assert_eq!(state_from_systemd(false, "inactive"), VllmState::Stopped);
        assert_eq!(state_from_systemd(false, ""), VllmState::Stopped);
    }
}

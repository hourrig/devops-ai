use crate::hf::{
    self, ActiveJobs, ApiType, Deployment, Hardware, HfAccount, HfAccountsLock, LlmJob, Model, Video,
};
use crate::{rentals, vllm};
use tauri::{AppHandle, State};

#[tauri::command]
pub fn list_hf_accounts(app: AppHandle) -> Result<Vec<HfAccount>, String> {
    hf::accounts(&app)
}

#[tauri::command]
pub async fn add_hf_account(
    app: AppHandle,
    lock: State<'_, HfAccountsLock>,
    label: String,
    token: String,
) -> Result<HfAccount, String> {
    hf::add_account(&app, &lock, &label, &token).await
}

#[tauri::command]
pub async fn delete_hf_account(
    app: AppHandle,
    lock: State<'_, HfAccountsLock>,
    id: String,
) -> Result<(), String> {
    hf::delete_account(&app, &lock, &id).await
}

#[tauri::command]
pub async fn search_models(query: String) -> Result<Vec<Model>, String> {
    hf::search_models(&query).await
}

#[tauri::command]
pub async fn hf_hardware() -> Result<Vec<Hardware>, String> {
    hf::hardware().await
}

#[tauri::command]
pub async fn hf_active_jobs(app: AppHandle) -> Result<ActiveJobs, String> {
    hf::active_jobs(&app).await
}

#[tauri::command]
pub async fn hf_llm_status(
    app: AppHandle,
    account_id: String,
    project_id: String,
    api_type: ApiType,
) -> Result<Option<LlmJob>, String> {
    hf::status(&app, &account_id, &project_id, api_type).await
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn hf_llm_start(
    app: AppHandle,
    account_id: String,
    project_id: String,
    api_type: ApiType,
    model: String,
    task: Option<String>,
    gated: bool,
    flavor: String,
    time_limit_minutes: u32,
) -> Result<LlmJob, String> {
    let wanted = Deployment {
        project_id: &project_id,
        api: api_type,
        model: &model,
        task: task.as_deref(),
        gated,
        flavor: &flavor,
        time_limit_minutes,
    };
    hf::start(&app, &account_id, wanted).await
}

#[tauri::command]
pub async fn hf_llm_stop(app: AppHandle, account_id: String, job_id: String) -> Result<(), String> {
    hf::stop(&app, &account_id, &job_id).await
}

#[tauri::command]
pub async fn hf_llm_logs(
    app: AppHandle,
    account_id: String,
    job_id: String,
) -> Result<String, String> {
    hf::logs(&app, &account_id, &job_id).await
}

#[tauri::command]
pub async fn hf_llm_chat(
    app: AppHandle,
    account_id: String,
    project_id: String,
    model: String,
    prompt: String,
) -> Result<String, String> {
    hf::chat(&app, &account_id, &project_id, &model, &prompt).await
}

#[tauri::command]
pub async fn hf_video_submit(
    app: AppHandle,
    account_id: String,
    project_id: String,
    prompt: String,
    seconds: Option<u32>,
) -> Result<Video, String> {
    hf::video_submit(&app, &account_id, &project_id, &prompt, seconds).await
}

#[tauri::command]
pub async fn hf_video_status(
    app: AppHandle,
    account_id: String,
    project_id: String,
    video_id: String,
) -> Result<Video, String> {
    hf::video_status(&app, &account_id, &project_id, &video_id).await
}

#[tauri::command]
pub async fn hf_video_download(
    app: AppHandle,
    account_id: String,
    project_id: String,
    video_id: String,
) -> Result<String, String> {
    hf::video_download(&app, &account_id, &project_id, &video_id).await
}

/// A test prompt to an AWS deployment, through the SSH tunnel.
#[tauri::command]
pub async fn aws_llm_chat(app: AppHandle, id: String, prompt: String) -> Result<String, String> {
    let record = rentals::get_record(&app, &id)
        .await
        .ok_or_else(|| format!("No rental with id {id}"))?;
    let model = record.gpu.ok_or("This rental serves no model")?.model;
    let url = vllm::status(&app, &id)
        .await?
        .url
        .ok_or("The connection to the server isn't open yet")?;
    hf::chat_completion(&url, None, &model, &prompt).await
}

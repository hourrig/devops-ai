use crate::project_kind::Ide;
use crate::rentals::{
    self, GithubRepoSelection, LocalProjectSelection, RentalDto, RentalStatus, RentalsState,
};
use crate::toolchain::{self, ToolRequirement};
use crate::vllm::{self, GpuRentalRequest, VllmAction, VllmStatus};
use tauri::{AppHandle, State};

#[tauri::command]
pub async fn start_rental(
    app: AppHandle,
    account_id: String,
    machine_profile: String,
    project_name: String,
    vm_username: String,
    vm_password: String,
    github_repo: Option<GithubRepoSelection>,
    local_project: Option<LocalProjectSelection>,
    ides: Vec<Ide>,
    tools: Vec<ToolRequirement>,
    gpu: Option<GpuRentalRequest>,
    llm_project_id: Option<String>,
) -> Result<RentalDto, String> {
    toolchain::validate(&tools)?;
    if let Some(gpu) = &gpu {
        gpu.validate()?;
        if llm_project_id.is_some()
            && vllm::model_kind(&gpu.model, gpu.task.as_deref())? == vllm::ModelKind::Video
        {
            return Err("Video generation is only supported on Hugging Face so far".to_string());
        }
    }
    let id = uuid::Uuid::new_v4().to_string();
    let record = rentals::new_record(
        id.clone(),
        account_id.clone(),
        machine_profile.clone(),
        project_name,
        vm_username.clone(),
        github_repo,
        local_project,
    );
    let mut record = record;
    record.llm_project_id = llm_project_id;
    record.gpu = gpu.as_ref().map(|g| rentals::GpuRentalInfo {
        model: g.model.clone(),
        time_limit_minutes: g.time_limit_minutes,
        volume_gb: g.volume_gb,
        expires_at: None,
    });
    let dto = record.to_dto();

    rentals::insert_record(&app, record).await;

    let app_for_task = app.clone();
    tauri::async_runtime::spawn(async move {
        rentals::provision(
            app_for_task,
            id,
            account_id,
            machine_profile,
            vm_username,
            vm_password,
            ides,
            tools,
            gpu,
        )
        .await;
    });

    Ok(dto)
}

#[tauri::command]
pub async fn get_rental(state: State<'_, RentalsState>, id: String) -> Result<RentalDto, String> {
    let map = state.0.lock().await;
    map.get(&id)
        .map(|r| r.to_dto())
        .ok_or_else(|| format!("No rental with id {id}"))
}

#[tauri::command]
pub async fn list_rentals(app: AppHandle) -> Result<Vec<RentalDto>, String> {
    Ok(rentals::list_dtos(&app).await)
}

#[tauri::command]
pub async fn get_rental_actual_cost(
    app: AppHandle,
    id: String,
    force: Option<bool>,
) -> Result<crate::aws::cost::ActualCost, String> {
    rentals::actual_cost(&app, &id, force.unwrap_or(false)).await
}

#[tauri::command]
pub async fn refresh_rental_access(app: AppHandle, id: String) -> Result<(), String> {
    rentals::refresh_access(&app, &id).await
}

#[tauri::command]
pub async fn get_provisioning_log(app: AppHandle, id: String) -> Result<Vec<String>, String> {
    Ok(rentals::get_provisioning_log(&app, &id).await)
}

#[tauri::command]
pub async fn stop_rental(
    app: AppHandle,
    state: State<'_, RentalsState>,
    id: String,
) -> Result<RentalDto, String> {
    let dto_after_mark = {
        let mut map = state.0.lock().await;
        let record = map
            .get_mut(&id)
            .ok_or_else(|| format!("No rental with id {id}"))?;

        if matches!(record.status, RentalStatus::Released) {
            return Ok(record.to_dto());
        }

        record.status = RentalStatus::Stopping;
        let dto = record.to_dto();
        rentals::persist(&app, &map);
        dto
    };

    let app_for_task = app.clone();
    let id_for_task = id.clone();
    tauri::async_runtime::spawn(async move {
        rentals::stop(app_for_task, id_for_task).await;
    });

    Ok(dto_after_mark)
}

#[tauri::command]
pub async fn list_instance_types(
    app: AppHandle,
    account_id: String,
) -> Result<Vec<crate::aws::instance_types::InstanceTypeOption>, String> {
    rentals::instance_types(&app, &account_id).await
}

/// Add time to a GPU rental's limit; re-arms the VM's shutdown timer.
#[tauri::command]
pub async fn extend_rental(app: AppHandle, id: String, minutes: u32) -> Result<RentalDto, String> {
    if minutes == 0 {
        return Err("Choose how many minutes to add".to_string());
    }
    rentals::extend(&app, &id, minutes).await
}

#[tauri::command]
pub async fn vllm_status(app: AppHandle, id: String) -> Result<VllmStatus, String> {
    vllm::status(&app, &id).await
}

#[tauri::command]
pub async fn vllm_control(app: AppHandle, id: String, action: VllmAction) -> Result<(), String> {
    vllm::control(&app, &id, action).await
}

#[tauri::command]
pub async fn vllm_logs(app: AppHandle, id: String, lines: Option<u32>) -> Result<String, String> {
    vllm::logs(&app, &id, lines.unwrap_or(200)).await
}

#[tauri::command]
pub fn has_saved_hf_token() -> bool {
    vllm::has_saved_token()
}

#[tauri::command]
pub fn forget_hf_token() {
    vllm::forget_token()
}

//! LLM deployments on Hugging Face Jobs, and Hugging Face model search.
//!
//! Nothing about a job is stored locally. Jobs are tagged with their project
//! and looked up on Hugging Face, so a job started before an app restart is
//! still found (and can still be stopped).

use crate::vllm::{self, ModelKind};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::time::Duration;
use tauri::{AppHandle, Manager};
use tokio::sync::Mutex;

const HUB: &str = "https://huggingface.co";
/// Separate from the model-download token in `vllm.rs`: this one can start
/// jobs, which spend money.
const KEYRING_SERVICE: &str = "com.paragdulam.remotedevmachine.huggingface";
/// Names and ids only; each token is in the keychain under the account id.
const ACCOUNTS_FILE: &str = "hf_accounts.json";

const LABEL_KEY: &str = "app";
const LABEL_VALUE: &str = "hourrig-llm";
const PROJECT_LABEL: &str = "hourrig-project";

/// What kind of REST API a deployment serves. Each kind has its own server
/// image, command, port and health check; ComfyUI will be the next one.
#[derive(Debug, Clone, Copy, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum ApiType {
    Openai,
}

struct Server {
    image: &'static str,
    port: u16,
    health_path: &'static str,
}

impl ApiType {
    fn server(self) -> Server {
        match self {
            ApiType::Openai => Server {
                // vLLM-Omni is the API layer. It is built on the vLLM image and
                // hands everything without `--omni` to plain vLLM.
                image: "vllm/vllm-omni:v0.34.0",
                port: 8000,
                health_path: "/health",
            },
        }
    }

    fn command(self, model: &str, kind: ModelKind) -> Vec<String> {
        let port = self.server().port.to_string();
        match self {
            ApiType::Openai => {
                let mut command =
                    vec!["vllm", "serve", model, "--host", "0.0.0.0", "--port", &port];
                match kind {
                    // Without this vLLM asks for the model's full context
                    // length, and quits if the GPU can't hold it.
                    ModelKind::Chat => command.extend(["--max-model-len", "auto"]),
                    ModelKind::Omni | ModelKind::Video => command.push("--omni"),
                }
                command.into_iter().map(str::to_string).collect()
            }
        }
    }
}

pub const MIN_TIME_LIMIT_MINUTES: u32 = 15;
pub const MAX_TIME_LIMIT_MINUTES: u32 = 4 * 60;

/// The Jobs proxy charges this on top of the hardware for an exposed port.
const EXPOSE_USD_PER_HOUR: f64 = 0.01;

#[derive(Default)]
pub struct HfAccountsLock(pub Mutex<()>);

/// A saved Hugging Face account. Never carries the token.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HfAccount {
    pub id: String,
    pub label: String,
    /// Hugging Face user name; the namespace jobs run under.
    pub name: String,
    pub created_at: String,
}

struct Session {
    token: String,
    name: String,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Hardware {
    pub name: String,
    pub label: String,
    pub gpu_count: u32,
    /// Memory across all the GPUs.
    pub vram_gb: u32,
    pub usd_per_hour: f64,
    /// Hugging Face's own word: "available", "low", …
    pub availability: String,
}

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum JobState {
    /// Waiting for the hardware.
    Scheduling,
    /// The job runs but the model isn't answering yet.
    Starting,
    Ready,
    Stopped,
    Failed,
}

impl JobState {
    /// Whether the job is still being billed, or about to be.
    fn is_active(self) -> bool {
        matches!(self, Self::Scheduling | Self::Starting | Self::Ready)
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LlmJob {
    pub id: String,
    pub state: JobState,
    pub url: Option<String>,
    pub flavor: String,
    pub created_at: String,
    pub started_at: Option<String>,
    pub time_limit_minutes: u64,
    pub message: Option<String>,
    /// Known once a chat model is ready.
    pub context_length: Option<u64>,
}

fn entry(id: &str) -> Result<keyring::Entry, String> {
    keyring::Entry::new(KEYRING_SERVICE, id).map_err(|e| e.to_string())
}

fn accounts_path(app: &AppHandle) -> Result<std::path::PathBuf, String> {
    let dir = app.path().app_local_data_dir().map_err(|e| e.to_string())?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir.join(ACCOUNTS_FILE))
}

pub fn accounts(app: &AppHandle) -> Result<Vec<HfAccount>, String> {
    let path = accounts_path(app)?;
    if !path.exists() {
        return Ok(Vec::new());
    }
    let raw = std::fs::read_to_string(&path).map_err(|e| e.to_string())?;
    serde_json::from_str(&raw).map_err(|e| e.to_string())
}

fn write_accounts(app: &AppHandle, accounts: &[HfAccount]) -> Result<(), String> {
    let raw = serde_json::to_string_pretty(accounts).map_err(|e| e.to_string())?;
    std::fs::write(accounts_path(app)?, raw).map_err(|e| e.to_string())
}

fn session(app: &AppHandle, id: &str) -> Result<Session, String> {
    let account = accounts(app)?
        .into_iter()
        .find(|a| a.id == id)
        .ok_or("That Hugging Face account is no longer saved")?;
    Ok(Session {
        token: entry(&account.id)?
            .get_password()
            .map_err(|e| e.to_string())?,
        name: account.name,
    })
}

/// Checks the token with Hugging Face, then saves the account.
pub async fn add_account(
    app: &AppHandle,
    lock: &HfAccountsLock,
    label: &str,
    token: &str,
) -> Result<HfAccount, String> {
    let label = label.trim();
    if label.is_empty() {
        return Err("Enter a label for the account".to_string());
    }
    let token = token.trim();
    crate::vllm::validate_hf_token(token)?;
    let who = send(client().get(format!("{HUB}/api/whoami-v2")), token).await?;
    let name = who["name"]
        .as_str()
        .filter(|n| is_namespace(n))
        .ok_or("Hugging Face did not return a user name")?
        .to_string();

    let _guard = lock.0.lock().await;
    let mut saved = accounts(app)?;
    if let Some(existing) = saved.iter().find(|a| a.name == name) {
        return Err(format!(
            "@{name} is already saved as \"{}\". Remove it first to change its token.",
            existing.label
        ));
    }
    let account = HfAccount {
        id: uuid::Uuid::new_v4().to_string(),
        label: label.to_string(),
        name,
        created_at: chrono::Utc::now().to_rfc3339(),
    };
    entry(&account.id)?
        .set_password(token)
        .map_err(|e| e.to_string())?;
    saved.push(account.clone());
    write_accounts(app, &saved)?;
    Ok(account)
}

pub async fn delete_account(
    app: &AppHandle,
    lock: &HfAccountsLock,
    id: &str,
) -> Result<(), String> {
    let _guard = lock.0.lock().await;
    let mut saved = accounts(app)?;
    let before = saved.len();
    saved.retain(|a| a.id != id);
    if saved.len() == before {
        return Ok(());
    }
    match entry(id)?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => {}
        Err(e) => return Err(e.to_string()),
    }
    write_accounts(app, &saved)
}

fn client() -> reqwest::Client {
    reqwest::Client::new()
}

async fn send(request: reqwest::RequestBuilder, token: &str) -> Result<Value, String> {
    let response = request
        .bearer_auth(token)
        .timeout(Duration::from_secs(30))
        .send()
        .await
        .map_err(|e| format!("Could not reach Hugging Face: {e}"))?;
    let status = response.status().as_u16();
    let body = response.text().await.unwrap_or_default();
    if (200..300).contains(&status) {
        Ok(serde_json::from_str(&body).unwrap_or(Value::Null))
    } else {
        Err(api_error(status, &body))
    }
}

fn api_error(status: u16, body: &str) -> String {
    let detail = serde_json::from_str::<Value>(body)
        .ok()
        .and_then(|v| v["error"].as_str().map(str::to_string))
        .unwrap_or_else(|| format!("HTTP {status}"));
    let hint = match status {
        401 => " Check that the token is correct.",
        402 => " Add credit at huggingface.co/settings/billing.",
        403 => " The token needs permission to run jobs.",
        _ => "",
    };
    format!("Hugging Face: {detail}.{hint}")
}

pub async fn hardware() -> Result<Vec<Hardware>, String> {
    let response = client()
        .get(format!("{HUB}/api/jobs/hardware"))
        .timeout(Duration::from_secs(20))
        .send()
        .await
        .and_then(|r| r.error_for_status())
        .map_err(|e| format!("Could not get Hugging Face hardware prices: {e}"))?;
    let list: Vec<Value> = response.json().await.map_err(|e| e.to_string())?;
    Ok(offered_hardware(&list))
}

/// Every GPU option, cheapest first.
fn offered_hardware(list: &[Value]) -> Vec<Hardware> {
    let mut offered: Vec<Hardware> = list.iter().filter_map(parse_hardware).collect();
    offered.sort_by(|a, b| a.usd_per_hour.total_cmp(&b.usd_per_hour));
    offered
}

fn parse_hardware(item: &Value) -> Option<Hardware> {
    let gpu = &item["accelerator"];
    if gpu["type"] != "gpu" {
        return None;
    }
    let name = item["name"].as_str()?;
    let gpu_count: u32 = gpu["quantity"].as_str()?.parse().ok().filter(|n| *n > 0)?;
    let vram_gb: u32 = gpu["vram"]
        .as_str()?
        .split_whitespace()
        .next()?
        .parse()
        .ok()?;
    Some(Hardware {
        name: name.to_string(),
        label: item["prettyName"].as_str().unwrap_or(name).to_string(),
        gpu_count,
        vram_gb,
        usd_per_hour: item["unitCostUSD"].as_f64()? * 60.0 + EXPOSE_USD_PER_HOUR,
        availability: item["availability"].as_str().unwrap_or("").to_string(),
    })
}

/// A project id as sent by the app: it becomes a job label.
fn is_project_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64 && id.chars().all(|c| c.is_ascii_alphanumeric())
}

/// `token` is passed to the job only for gated models, which the server needs
/// it to download.
fn job_spec(
    api: ApiType,
    project_id: &str,
    model: &str,
    kind: ModelKind,
    flavor: &str,
    time_limit_minutes: u32,
    token: Option<&str>,
) -> Value {
    let mut spec = json!({
        "dockerImage": api.server().image,
        "command": api.command(model, kind),
        "arguments": [],
        "environment": {},
        "flavor": flavor,
        "timeoutSeconds": u64::from(time_limit_minutes) * 60,
        "labels": { LABEL_KEY: LABEL_VALUE, PROJECT_LABEL: project_id },
        "expose": { "ports": [api.server().port] },
    });
    if let Some(token) = token {
        spec["secrets"] = json!({ "HF_TOKEN": token });
    }
    spec
}

fn validate_time_limit(time_limit_minutes: u32) -> Result<(), String> {
    if !(MIN_TIME_LIMIT_MINUTES..=MAX_TIME_LIMIT_MINUTES).contains(&time_limit_minutes) {
        return Err(format!(
            "The time limit must be between {MIN_TIME_LIMIT_MINUTES} minutes and {} hours",
            MAX_TIME_LIMIT_MINUTES / 60
        ));
    }
    Ok(())
}

fn validate_flavor(flavor: &str, offered: &[Hardware]) -> Result<(), String> {
    if offered.iter().any(|h| h.name == flavor) {
        Ok(())
    } else {
        Err(format!("Unknown hardware: {flavor}"))
    }
}

/// Job ids and user names go into request paths.
fn is_job_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64 && id.chars().all(|c| c.is_ascii_alphanumeric())
}

fn is_namespace(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 96
        && name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_'))
}

/// Only an address on the Jobs proxy may be sent the token.
fn is_proxy_url(url: &str) -> bool {
    url.strip_prefix("https://")
        .and_then(|host| host.strip_suffix(".hf.jobs"))
        .is_some_and(|sub| {
            !sub.is_empty() && sub.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
        })
}

fn state_from_stage(stage: &str, api_answers: bool) -> JobState {
    match stage {
        "SCHEDULING" => JobState::Scheduling,
        "RUNNING" | "UPDATING" if api_answers => JobState::Ready,
        "RUNNING" | "UPDATING" => JobState::Starting,
        "ERROR" => JobState::Failed,
        _ => JobState::Stopped,
    }
}

/// Reads one job as Hugging Face returns it; `state` assumes the API is not
/// answering yet.
fn parse_job(job: &Value) -> Option<LlmJob> {
    let text = |v: &Value| v.as_str().map(str::to_string);
    Some(LlmJob {
        id: text(&job["id"]).filter(|id| is_job_id(id))?,
        state: state_from_stage(job["status"]["stage"].as_str()?, false),
        url: text(&job["status"]["exposeUrls"][0]).filter(|u| is_proxy_url(u)),
        flavor: text(&job["flavor"]).unwrap_or_default(),
        created_at: text(&job["createdAt"]).unwrap_or_default(),
        started_at: text(&job["startedAt"]),
        time_limit_minutes: job["timeout"].as_u64().unwrap_or(0) / 60,
        message: text(&job["status"]["message"]),
        context_length: None,
    })
}

/// The job to show: a running one if there is one, else the newest.
fn pick_job(jobs: Vec<LlmJob>) -> Option<LlmJob> {
    jobs.into_iter()
        .max_by_key(|j| (j.state.is_active(), j.created_at.clone()))
}

async fn find_job(account: &Session, project_id: &str) -> Result<Option<LlmJob>, String> {
    if !is_project_id(project_id) {
        return Err("Invalid project id".to_string());
    }
    let request = client()
        .get(format!("{HUB}/api/jobs/{}", account.name))
        .query(&[("label", format!("{PROJECT_LABEL}={project_id}"))]);
    let list = send(request, &account.token).await?;
    let jobs = list
        .as_array()
        .map(|items| {
            items
                .iter()
                .filter(|job| job["labels"][PROJECT_LABEL] == project_id)
                .filter_map(parse_job)
                .collect()
        })
        .unwrap_or_default();
    Ok(pick_job(jobs))
}

/// A deployment that is being billed, or about to be.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ActiveJob {
    pub account_id: String,
    pub project_id: String,
    pub model: String,
    pub usd_per_hour: Option<f64>,
    pub job: LlmJob,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountError {
    pub account_id: String,
    pub message: String,
}

#[derive(Debug, Serialize)]
pub struct ActiveJobs {
    pub jobs: Vec<ActiveJob>,
    /// Accounts that couldn't be asked, so their jobs are unknown.
    pub errors: Vec<AccountError>,
}

fn parse_active(item: &Value, account_id: &str) -> Option<ActiveJob> {
    let job = parse_job(item).filter(|job| job.state.is_active())?;
    let project_id = item["labels"][PROJECT_LABEL]
        .as_str()
        .filter(|id| is_project_id(id))?;
    Some(ActiveJob {
        account_id: account_id.to_string(),
        project_id: project_id.to_string(),
        // `vllm serve <model> …`
        model: item["command"][2].as_str().unwrap_or_default().to_string(),
        usd_per_hour: None,
        job,
    })
}

async fn account_jobs(app: &AppHandle, id: &str) -> Result<Vec<ActiveJob>, String> {
    let account = session(app, id)?;
    let request = client()
        .get(format!("{HUB}/api/jobs/{}", account.name))
        .query(&[("label", format!("{LABEL_KEY}={LABEL_VALUE}"))]);
    let list = send(request, &account.token).await?;
    Ok(list
        .as_array()
        .map(|items| {
            items
                .iter()
                .filter(|item| item["labels"][LABEL_KEY] == LABEL_VALUE)
                .filter_map(|item| parse_active(item, id))
                .collect()
        })
        .unwrap_or_default())
}

/// The running deployments of every saved account, including any whose project
/// has since been removed.
pub async fn active_jobs(app: &AppHandle) -> Result<ActiveJobs, String> {
    let mut found = ActiveJobs {
        jobs: Vec::new(),
        errors: Vec::new(),
    };
    for account in accounts(app)? {
        match account_jobs(app, &account.id).await {
            Ok(jobs) => found.jobs.extend(jobs),
            Err(message) => found.errors.push(AccountError {
                account_id: account.id,
                message,
            }),
        }
    }
    if !found.jobs.is_empty() {
        // A missing price shouldn't hide a job that's being billed.
        let prices = hardware().await.unwrap_or_default();
        for active in &mut found.jobs {
            active.usd_per_hour = prices
                .iter()
                .find(|h| h.name == active.job.flavor)
                .map(|h| h.usd_per_hour);
        }
    }
    Ok(found)
}

async fn answers(url: &str, path: &str, token: &str) -> bool {
    client()
        .get(format!("{url}{path}"))
        .bearer_auth(token)
        .timeout(Duration::from_secs(5))
        .send()
        .await
        .map(|r| r.status().is_success())
        .unwrap_or(false)
}

/// The project's job, with `Ready` set only if its health check passes now.
pub async fn status(
    app: &AppHandle,
    account_id: &str,
    project_id: &str,
    api: ApiType,
) -> Result<Option<LlmJob>, String> {
    let account = session(app, account_id)?;
    let Some(mut job) = find_job(&account, project_id).await? else {
        return Ok(None);
    };
    if job.state == JobState::Starting {
        if let Some(url) = &job.url {
            if answers(url, api.server().health_path, &account.token).await {
                job.state = JobState::Ready;
            }
        }
    }
    if let (JobState::Ready, Some(url)) = (job.state, &job.url) {
        job.context_length = vllm::served_models(url, Some(&account.token))
            .await
            .as_ref()
            .and_then(vllm::context_length);
    }
    Ok(Some(job))
}

pub struct Deployment<'a> {
    pub project_id: &'a str,
    pub api: ApiType,
    pub model: &'a str,
    pub task: Option<&'a str>,
    pub gated: bool,
    pub flavor: &'a str,
    pub time_limit_minutes: u32,
}

pub async fn start(
    app: &AppHandle,
    account_id: &str,
    wanted: Deployment<'_>,
) -> Result<LlmJob, String> {
    validate_time_limit(wanted.time_limit_minutes)?;
    crate::vllm::validate_model(wanted.model)?;
    let kind = vllm::model_kind(wanted.model, wanted.task)?;
    if kind == ModelKind::Video && wanted.flavor != vllm::VIDEO_FLAVOR {
        return Err(format!(
            "Video generation has only been tried on {}",
            vllm::VIDEO_FLAVOR
        ));
    }
    validate_flavor(wanted.flavor, &hardware().await?)?;
    let account = session(app, account_id)?;
    if find_job(&account, wanted.project_id)
        .await?
        .is_some_and(|j| j.state.is_active())
    {
        return Err("This project is already deployed. Stop it first.".to_string());
    }
    let spec = job_spec(
        wanted.api,
        wanted.project_id,
        wanted.model,
        kind,
        wanted.flavor,
        wanted.time_limit_minutes,
        wanted.gated.then_some(account.token.as_str()),
    );
    let request = client()
        .post(format!("{HUB}/api/jobs/{}", account.name))
        .json(&spec);
    let job = send(request, &account.token).await?;
    parse_job(&job).ok_or_else(|| {
        "Hugging Face accepted the job but sent an unexpected reply. \
         Check huggingface.co/settings/jobs."
            .to_string()
    })
}

/// The session and address of a project's running deployment.
async fn running(
    app: &AppHandle,
    account_id: &str,
    project_id: &str,
) -> Result<(Session, String), String> {
    let account = session(app, account_id)?;
    let url = find_job(&account, project_id)
        .await?
        .filter(|job| job.state.is_active())
        .and_then(|job| job.url)
        .ok_or("This project has no running deployment")?;
    Ok((account, url))
}

/// Sends one chat message to a running deployment and returns the reply.
pub async fn chat(
    app: &AppHandle,
    account_id: &str,
    project_id: &str,
    model: &str,
    prompt: &str,
) -> Result<String, String> {
    let (account, url) = running(app, account_id, project_id).await?;
    chat_completion(&url, Some(&account.token), model, prompt).await
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Video {
    pub id: String,
    /// The server's own word: "queued", "in_progress", "completed", "failed".
    pub status: String,
    pub progress: Option<f64>,
    pub error: Option<String>,
}

/// Video ids go into request paths and file names.
fn is_video_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 128
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_'))
}

fn parse_video(value: &Value) -> Option<Video> {
    let error = &value["error"];
    Some(Video {
        id: value["id"]
            .as_str()
            .filter(|id| is_video_id(id))?
            .to_string(),
        status: value["status"].as_str()?.to_string(),
        progress: value["progress"].as_f64(),
        error: error["message"]
            .as_str()
            .or_else(|| error.as_str())
            .map(str::to_string),
    })
}

async fn video_reply(request: reqwest::RequestBuilder, token: &str) -> Result<Video, String> {
    let response = request
        .bearer_auth(token)
        .timeout(Duration::from_secs(60))
        .send()
        .await
        .map_err(|e| format!("The server did not answer: {e}"))?;
    let status = response.status().as_u16();
    let body = response.text().await.unwrap_or_default();
    if !(200..300).contains(&status) {
        let detail: String = body.chars().take(400).collect();
        return Err(format!("The server answered {status}: {detail}"));
    }
    serde_json::from_str(&body)
        .ok()
        .as_ref()
        .and_then(parse_video)
        .ok_or_else(|| "The server sent an unexpected reply".to_string())
}

const VIDEO_FPS: u32 = 24;

/// Frames for a clip of `seconds`. Without a length it's the short clip that was
/// tried by hand; 5 seconds is what the model is designed for.
fn video_frames(seconds: Option<u32>) -> u32 {
    seconds.map_or(33, |s| s.clamp(1, 5) * VIDEO_FPS + 1)
}

/// Asks a running video deployment for a 480p clip.
pub async fn video_submit(
    app: &AppHandle,
    account_id: &str,
    project_id: &str,
    prompt: &str,
    seconds: Option<u32>,
) -> Result<Video, String> {
    let (account, url) = running(app, account_id, project_id).await?;
    let form = reqwest::multipart::Form::new()
        .text("prompt", prompt.to_string())
        .text("size", "832x480")
        .text("num_frames", video_frames(seconds).to_string())
        .text("fps", VIDEO_FPS.to_string())
        .text("num_inference_steps", "30");
    let request = client().post(format!("{url}/v1/videos")).multipart(form);
    video_reply(request, &account.token).await
}

pub async fn video_status(
    app: &AppHandle,
    account_id: &str,
    project_id: &str,
    video_id: &str,
) -> Result<Video, String> {
    if !is_video_id(video_id) {
        return Err("Invalid video id".to_string());
    }
    let (account, url) = running(app, account_id, project_id).await?;
    let request = client().get(format!("{url}/v1/videos/{video_id}"));
    video_reply(request, &account.token).await
}

/// Saves a finished video to the Downloads folder and returns its path.
pub async fn video_download(
    app: &AppHandle,
    account_id: &str,
    project_id: &str,
    video_id: &str,
) -> Result<String, String> {
    if !is_video_id(video_id) {
        return Err("Invalid video id".to_string());
    }
    let (account, url) = running(app, account_id, project_id).await?;
    let response = client()
        .get(format!("{url}/v1/videos/{video_id}/content"))
        .bearer_auth(&account.token)
        .timeout(Duration::from_secs(300))
        .send()
        .await
        .and_then(|r| r.error_for_status())
        .map_err(|e| format!("Could not download the video: {e}"))?;
    let bytes = response
        .bytes()
        .await
        .map_err(|e| format!("Could not download the video: {e}"))?;
    let path = app
        .path()
        .download_dir()
        .map_err(|e| e.to_string())?
        .join(format!("{video_id}.mp4"));
    std::fs::write(&path, bytes).map_err(|e| format!("Could not save the video: {e}"))?;
    Ok(path.to_string_lossy().into_owned())
}

/// One request to an OpenAI-compatible server.
pub async fn chat_completion(
    base: &str,
    token: Option<&str>,
    model: &str,
    prompt: &str,
) -> Result<String, String> {
    let mut request = client()
        .post(format!("{base}/v1/chat/completions"))
        .json(&json!({
            "model": model,
            "messages": [{ "role": "user", "content": prompt }],
            "max_tokens": 512,
        }))
        .timeout(Duration::from_secs(120));
    if let Some(token) = token {
        request = request.bearer_auth(token);
    }
    let response = request
        .send()
        .await
        .map_err(|e| format!("The server did not answer: {e}"))?;
    let status = response.status().as_u16();
    let body = response.text().await.unwrap_or_default();
    if !(200..300).contains(&status) {
        let detail: String = body.chars().take(400).collect();
        return Err(format!("The server answered {status}: {detail}"));
    }
    chat_reply(&body).ok_or_else(|| "The server sent no reply text".to_string())
}

fn chat_reply(body: &str) -> Option<String> {
    let value: Value = serde_json::from_str(body).ok()?;
    value["choices"][0]["message"]["content"]
        .as_str()
        .map(str::to_string)
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Model {
    pub id: String,
    pub downloads: u64,
    /// Size of the weights; null when the hub doesn't know it.
    pub size_bytes: Option<u64>,
    /// Access has to be granted on the model's page first.
    pub gated: bool,
    /// What the model does, e.g. "text-generation"; not every model says.
    pub task: Option<String>,
}

/// Any model on the Hugging Face hub, most downloaded first.
pub async fn search_models(query: &str) -> Result<Vec<Model>, String> {
    let response = client()
        .get(format!("{HUB}/api/models"))
        .query(&[
            ("search", query.trim()),
            ("sort", "downloads"),
            ("limit", "20"),
            ("expand[]", "downloads"),
            ("expand[]", "gated"),
            ("expand[]", "pipeline_tag"),
            ("expand[]", "safetensors"),
        ])
        .timeout(Duration::from_secs(20))
        .send()
        .await
        .and_then(|r| r.error_for_status())
        .map_err(|e| format!("Could not search Hugging Face models: {e}"))?;
    let list: Vec<Value> = response.json().await.map_err(|e| e.to_string())?;
    Ok(list.iter().filter_map(parse_model).collect())
}

fn parse_model(item: &Value) -> Option<Model> {
    Some(Model {
        id: item["id"]
            .as_str()
            .filter(|id| crate::vllm::validate_model(id).is_ok())?
            .to_string(),
        downloads: item["downloads"].as_u64().unwrap_or(0),
        size_bytes: item["safetensors"]["totalFileSize"].as_u64(),
        // `false`, or a string naming how access is granted.
        gated: !matches!(item["gated"], Value::Bool(false) | Value::Null),
        task: item["pipeline_tag"].as_str().map(str::to_string),
    })
}

pub async fn stop(app: &AppHandle, account_id: &str, id: &str) -> Result<(), String> {
    if !is_job_id(id) {
        return Err("Invalid job id".to_string());
    }
    let account = session(app, account_id)?;
    let request = client().post(format!("{HUB}/api/jobs/{}/{id}/cancel", account.name));
    send(request, &account.token).await.map(|_| ())
}

/// The last lines of a job's log. The endpoint is an event stream that stays
/// open, so read until it goes quiet.
pub async fn logs(app: &AppHandle, account_id: &str, id: &str) -> Result<String, String> {
    if !is_job_id(id) {
        return Err("Invalid job id".to_string());
    }
    let account = session(app, account_id)?;
    let mut response = client()
        .get(format!("{HUB}/api/jobs/{}/{id}/logs", account.name))
        .query(&[("tail", "200")])
        .bearer_auth(&account.token)
        .send()
        .await
        .map_err(|e| format!("Could not reach Hugging Face: {e}"))?;
    if !response.status().is_success() {
        return Err(api_error(response.status().as_u16(), ""));
    }
    let mut body = Vec::new();
    let deadline = tokio::time::Instant::now() + Duration::from_secs(8);
    while body.len() < 512 * 1024 && tokio::time::Instant::now() < deadline {
        match tokio::time::timeout(Duration::from_secs(2), response.chunk()).await {
            Ok(Ok(Some(chunk))) => body.extend_from_slice(&chunk),
            _ => break,
        }
    }
    Ok(log_text(&String::from_utf8_lossy(&body)))
}

/// Turns `data: {"data": "..."}` events into plain lines without colour codes.
fn log_text(stream: &str) -> String {
    let colours = regex::Regex::new("\u{1b}\\[[0-9;]*m").expect("valid pattern");
    stream
        .lines()
        .filter_map(|line| line.strip_prefix("data: "))
        .filter_map(|data| serde_json::from_str::<Value>(data).ok())
        .filter_map(|event| event["data"].as_str().map(str::to_string))
        .map(|line| colours.replace_all(&line, "").into_owned())
        .collect::<Vec<_>>()
        .join("\n")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn job(id: &str, stage: &str, created: &str) -> Value {
        json!({
            "id": id,
            "createdAt": created,
            "flavor": "l40sx1",
            "timeout": 3600,
            "status": { "stage": stage, "exposeUrls": [format!("https://{id}--8000.hf.jobs")] },
        })
    }

    #[test]
    fn job_spec_serves_the_model_and_sets_a_time_limit() {
        let spec = job_spec(
            ApiType::Openai,
            "p1",
            "org/model",
            ModelKind::Chat,
            "l40sx1",
            60,
            None,
        );
        assert_eq!(spec["timeoutSeconds"], 3600);
        assert_eq!(spec["expose"]["ports"], json!([8000]));
        assert_eq!(spec["labels"]["hourrig-project"], "p1");
        assert_eq!(spec["command"][2], "org/model");
        assert!(spec.get("secrets").is_none());
        let gated = job_spec(
            ApiType::Openai,
            "p1",
            "org/model",
            ModelKind::Chat,
            "l40sx1",
            60,
            Some("hf_x"),
        );
        assert_eq!(gated["secrets"]["HF_TOKEN"], "hf_x");
    }

    #[test]
    fn serves_each_kind_of_model_its_own_way() {
        let chat = ApiType::Openai.command("m", ModelKind::Chat).join(" ");
        assert!(chat.ends_with("--max-model-len auto"), "{chat}");
        assert!(!chat.contains("--omni"));
        let video = ApiType::Openai.command("m", ModelKind::Video).join(" ");
        assert!(video.ends_with("--omni"), "{video}");
    }

    #[test]
    fn sizes_a_clip_from_its_length() {
        assert_eq!(video_frames(None), 33);
        assert_eq!(video_frames(Some(5)), 121);
        assert_eq!(video_frames(Some(60)), 121);
    }

    #[test]
    fn reads_a_video() {
        let video = parse_video(&json!({"id": "video_1", "status": "failed",
            "error": {"message": "out of memory"}}))
        .unwrap();
        assert_eq!(video.error.as_deref(), Some("out of memory"));
        assert!(parse_video(&json!({"id": "../x", "status": "queued"})).is_none());
    }

    #[test]
    fn reads_models_and_chat_replies() {
        let model = parse_model(&json!({"id": "org/m", "downloads": 5, "gated": "manual",
            "safetensors": {"totalFileSize": 10}}))
        .unwrap();
        assert!(model.gated);
        assert_eq!(model.size_bytes, Some(10));
        assert!(
            !parse_model(&json!({"id": "m", "gated": false}))
                .unwrap()
                .gated
        );
        let body = r#"{"choices":[{"message":{"content":"hi"}}]}"#;
        assert_eq!(chat_reply(body).as_deref(), Some("hi"));
    }

    #[test]
    fn reads_a_job() {
        let parsed = parse_job(&job("abc123", "RUNNING", "2026-12-26T11:25:51Z")).unwrap();
        assert_eq!(parsed.state, JobState::Starting);
        assert_eq!(parsed.time_limit_minutes, 60);
        assert_eq!(parsed.url.as_deref(), Some("https://abc123--8000.hf.jobs"));
    }

    #[test]
    fn a_running_job_wins_over_a_newer_finished_one() {
        let jobs = [
            job("old", "RUNNING", "2026-12-26T10:00:00Z"),
            job("new", "CANCELED", "2026-12-26T11:00:00Z"),
        ];
        let picked = pick_job(jobs.iter().filter_map(parse_job).collect()).unwrap();
        assert_eq!(picked.id, "old");
    }

    #[test]
    fn only_live_jobs_count_as_rentals() {
        let mut item = job("abc", "RUNNING", "2026-12-26T10:00:00Z");
        item["labels"] = json!({ PROJECT_LABEL: "p1" });
        item["command"] = json!(["vllm", "serve", "org/model"]);
        let active = parse_active(&item, "acc").unwrap();
        assert_eq!(
            (active.project_id.as_str(), active.model.as_str()),
            ("p1", "org/model")
        );
        item["status"]["stage"] = json!("CANCELED");
        assert!(parse_active(&item, "acc").is_none());
    }

    #[test]
    fn maps_stages() {
        assert_eq!(state_from_stage("SCHEDULING", false), JobState::Scheduling);
        assert_eq!(state_from_stage("RUNNING", true), JobState::Ready);
        assert_eq!(state_from_stage("ERROR", false), JobState::Failed);
        assert_eq!(state_from_stage("CANCELED", false), JobState::Stopped);
    }

    #[test]
    fn token_only_goes_to_the_jobs_proxy() {
        assert!(is_proxy_url("https://abc--8000.hf.jobs"));
        assert!(!is_proxy_url("http://abc--8000.hf.jobs"));
        assert!(!is_proxy_url("https://evil.example/.hf.jobs"));
        assert!(!is_proxy_url("https://abc.hf.jobs.evil.example"));
    }

    fn gpu(name: &str, quantity: &str, vram: &str, per_minute: f64) -> Value {
        json!({"name": name, "prettyName": name, "unitCostUSD": per_minute,
            "availability": "available",
            "accelerator": {"type": "gpu", "quantity": quantity, "vram": vram}})
    }

    #[test]
    fn rejects_bad_time_limits_and_ids() {
        assert!(validate_time_limit(60).is_ok());
        assert!(validate_time_limit(5).is_err());
        assert!(validate_time_limit(600).is_err());
        assert!(!is_job_id("../whoami"));
    }

    #[test]
    fn lists_every_gpu_cheapest_first_with_the_open_port() {
        let list = [
            gpu("l40sx1", "1", "48 GB", 0.03),
            json!({"name": "cpu-basic", "unitCostUSD": 0.001, "accelerator": null}),
            gpu("t4-small", "1", "16 GB", 0.006),
        ];
        let offered = offered_hardware(&list);
        let names: Vec<_> = offered.iter().map(|h| h.name.as_str()).collect();
        assert_eq!(names, ["t4-small", "l40sx1"]);
        assert!((offered[1].usd_per_hour - 1.81).abs() < 1e-9);
    }

    #[test]
    fn only_starts_listed_hardware() {
        let offered = offered_hardware(&[gpu("t4-small", "1", "16 GB", 0.006)]);
        assert!(validate_flavor("t4-small", &offered).is_ok());
        assert!(validate_flavor("made-up", &offered).is_err());
    }

    #[test]
    fn turns_log_events_into_lines() {
        let stream = "data: {\"data\":\"\\u001b[32mINFO\\u001b[0m ready\"}\n\n: keep-alive\n";
        assert_eq!(log_text(stream), "INFO ready");
    }
}

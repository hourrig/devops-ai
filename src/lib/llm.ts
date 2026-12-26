import { invoke } from "@tauri-apps/api/core";

// Mirrors the Rust types in src-tauri/src/hf.rs.
export type ApiType = "openai" | "comfyui";

// One entry per kind of REST API a project can deploy. ComfyUI comes next:
// it needs its own server, model picker and consume panel.
export const API_TYPES: { id: ApiType; label: string; available: boolean }[] = [
  { id: "openai", label: "OpenAI REST Standard", available: true },
  { id: "comfyui", label: "ComfyUI REST API Standard", available: false },
];

export type JobState = "scheduling" | "starting" | "ready" | "stopped" | "failed";

export interface LlmJob {
  id: string;
  state: JobState;
  url: string | null;
  flavor: string;
  createdAt: string;
  startedAt: string | null;
  timeLimitMinutes: number;
  message: string | null;
  /** Known once a chat model is ready. */
  contextLength: number | null;
}

export interface HfHardware {
  name: string;
  label: string;
  gpuCount: number;
  vramGb: number;
  usdPerHour: number;
  availability: string;
}

export interface HfModel {
  id: string;
  downloads: number;
  sizeBytes: number | null;
  gated: boolean;
  task: string | null;
}

// Mirrors `model_kind` in src-tauri/src/vllm.rs.
export const VIDEO_MODEL = "Wan-AI/Wan2.2-TI2V-5B-Diffusers";
export const VIDEO_FLAVOR = "l40sx1";

export type ModelKind = "chat" | "omni" | "video";

/**
 * How the server runs this model, or null if it can't. Models that don't say
 * what they do are given the benefit of the doubt.
 */
export function modelKind(model: string, task: string | null): ModelKind | null {
  if (model === VIDEO_MODEL) return "video";
  if (task === null || task === "text-generation" || task === "image-text-to-text") return "chat";
  return task === "any-to-any" ? "omni" : null;
}

/** Why renting can't start with this model and GPU, or null if it can. */
export function blockReason(
  model: string,
  task: string | null,
  onHuggingFace: boolean,
  flavor: string | null,
): string | null {
  if (model === "") return null;
  const kind = modelKind(model, task);
  if (kind === null) return `The server can't run ${task} models yet.`;
  if (kind !== "video") return null;
  if (!onHuggingFace) return "Video generation is only supported on Hugging Face so far.";
  return flavor !== null && flavor !== VIDEO_FLAVOR
    ? `Video generation has only been tried on ${VIDEO_FLAVOR}. Pick that GPU.`
    : null;
}

export interface HfAccount {
  id: string;
  label: string;
  name: string;
  createdAt: string;
}

export const JOB_STATE_LABELS: Record<JobState, string> = {
  scheduling: "Waiting for a GPU",
  starting: "Downloading and loading the model",
  ready: "Ready",
  stopped: "Stopped",
  failed: "Failed",
};

export const LLM_TIME_LIMITS = [30, 60, 120, 240];

export function isActive(job: LlmJob | null): job is LlmJob {
  return job !== null && ["scheduling", "starting", "ready"].includes(job.state);
}

export function maxCost(usdPerHour: number, minutes: number): number {
  return (usdPerHour * minutes) / 60;
}

/** Minutes until the time limit stops the job, or null if it hasn't started. */
export function minutesLeft(job: LlmJob, now: number): number | null {
  if (!job.startedAt) return null;
  const end = Date.parse(job.startedAt) + job.timeLimitMinutes * 60_000;
  return Math.max(0, Math.round((end - now) / 60_000));
}

export function formatSize(bytes: number | null): string {
  return bytes === null ? "size unknown" : `${(bytes / 1e9).toFixed(1)} GB`;
}

/**
 * A rough check: the weights plus about a fifth for running them have to fit
 * in one GPU's memory. Unknown sizes are not flagged.
 */
export function mayNotFit(modelBytes: number | null, gpuVramGb: number): boolean {
  return modelBytes !== null && (modelBytes / 1e9) * 1.2 > gpuVramGb;
}

/** The addresses of an OpenAI-style server at `url`. */
export function openAiUrls(url: string) {
  return { base: `${url}/v1`, chat: `${url}/v1/chat/completions` };
}

export function curlExample(url: string, model: string, needsToken: boolean): string {
  const auth = needsToken ? `  -H "Authorization: Bearer $HF_TOKEN" \\\n` : "";
  return `curl ${openAiUrls(url).chat} \\
${auth}  -H "Content-Type: application/json" \\
  -d '{"model": "${model}", "messages": [{"role": "user", "content": "Hello"}]}'`;
}

export function pythonExample(url: string, model: string, needsToken: boolean): string {
  const key = needsToken ? `os.environ["HF_TOKEN"]` : `"not-needed"`;
  return `${needsToken ? "import os\n" : ""}from openai import OpenAI

client = OpenAI(base_url="${openAiUrls(url).base}", api_key=${key})
reply = client.chat.completions.create(
    model="${model}",
    messages=[{"role": "user", "content": "Hello"}],
)
print(reply.choices[0].message.content)`;
}

export const listHfAccounts = () => invoke<HfAccount[]>("list_hf_accounts");
export const addHfAccount = (label: string, token: string) =>
  invoke<HfAccount>("add_hf_account", { label, token });
export const deleteHfAccount = (id: string) => invoke<void>("delete_hf_account", { id });
export const searchModels = (query: string) => invoke<HfModel[]>("search_models", { query });
export const hfHardware = () => invoke<HfHardware[]>("hf_hardware");
export const hfLlmStatus = (accountId: string, projectId: string, apiType: ApiType) =>
  invoke<LlmJob | null>("hf_llm_status", { accountId, projectId, apiType });
export interface ActiveHfJob {
  accountId: string;
  projectId: string;
  model: string;
  usdPerHour: number | null;
  job: LlmJob;
}

export const hfActiveJobs = () =>
  invoke<{ jobs: ActiveHfJob[]; errors: { accountId: string; message: string }[] }>(
    "hf_active_jobs",
  );

/** Time on the GPU and what it has cost. Nothing is billed until the job starts. */
export function jobUsage(job: LlmJob, usdPerHour: number | null, now: number) {
  const ms = job.startedAt ? Math.max(0, now - Date.parse(job.startedAt)) : 0;
  return { ms, costUsd: usdPerHour === null ? null : (usdPerHour * ms) / 3_600_000 };
}

export const hfLlmStart = (request: {
  accountId: string;
  projectId: string;
  apiType: ApiType;
  model: string;
  task: string | null;
  gated: boolean;
  flavor: string;
  timeLimitMinutes: number;
}) => invoke<LlmJob>("hf_llm_start", request);
export const hfLlmStop = (accountId: string, jobId: string) =>
  invoke<void>("hf_llm_stop", { accountId, jobId });
export const hfLlmLogs = (accountId: string, jobId: string) =>
  invoke<string>("hf_llm_logs", { accountId, jobId });
export const hfLlmChat = (accountId: string, projectId: string, model: string, prompt: string) =>
  invoke<string>("hf_llm_chat", { accountId, projectId, model, prompt });
export const MAX_VIDEO_SECONDS = 5;

/**
 * The length asked for in a prompt ("a 5 second clip of…"), or null. A bare "s"
 * doesn't count, so "a 1950s car" isn't read as a length.
 */
export function promptSeconds(prompt: string): number | null {
  const found = /(?<![\d.])(\d+)[\s-]*sec(?:ond)?s?\b/i.exec(prompt);
  if (!found) return null;
  return Math.min(MAX_VIDEO_SECONDS, Math.max(1, Number(found[1])));
}

export interface Video {
  id: string;
  status: string;
  progress: number | null;
  error: string | null;
}

export const hfVideoSubmit = (
  accountId: string,
  projectId: string,
  prompt: string,
  seconds: number | null,
) => invoke<Video>("hf_video_submit", { accountId, projectId, prompt, seconds });
export const hfVideoStatus = (accountId: string, projectId: string, videoId: string) =>
  invoke<Video>("hf_video_status", { accountId, projectId, videoId });
export const hfVideoDownload = (accountId: string, projectId: string, videoId: string) =>
  invoke<string>("hf_video_download", { accountId, projectId, videoId });
export const awsLlmChat = (id: string, prompt: string) =>
  invoke<string>("aws_llm_chat", { id, prompt });
export const provisioningLog = (id: string) => invoke<string[]>("get_provisioning_log", { id });

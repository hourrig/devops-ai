# IPC API Reference

The frontend and Rust backend communicate exclusively through **Tauri commands** — `@tauri-apps/api/core`'s `invoke(command, args)` calling into `#[tauri::command]` functions registered in `src-tauri/src/lib.rs`'s `tauri::generate_handler![...]`. Argument objects use camelCase keys; Tauri/serde maps them onto the Rust functions' snake_case parameters automatically.

This is the entire IPC surface of the app (plus the GitHub-linking and terminal commands, which are documented in their modules).

## Commands

### `list_cloud_accounts`

| | |
|---|---|
| **Rust fn** | `commands/accounts.rs` |
| **Params** | *(none — `app: AppHandle` is injected automatically)* |
| **Returns** | `Result<Vec<CloudAccount>, String>` |
| **Frontend call site** | `src/lib/accounts.ts: listCloudAccounts()` |
| **Used by** | `AccountPicker.tsx`, `AccountsScreen.tsx` |

Reads `accounts.json` from the app's local data directory. Returns an empty list if the file doesn't exist yet.

---

### `add_cloud_account`

| | |
|---|---|
| **Rust fn** | `commands/accounts.rs` |
| **Params** | `label: String, provider: String, region: String, access_key_id: String, secret_access_key: String` |
| **Returns** | `Result<CloudAccount, String>` |
| **Frontend call site** | `src/lib/accounts.ts: addCloudAccount(req)` |
| **Used by** | `AccountsScreen.tsx` add-account form |

Validates the credentials **live** against AWS via `sts::get_caller_identity()` before saving anything. On success: generates a UUID, stores the secret in the OS keyring (service `com.paragdulam.remotedevmachine.accounts`, entry key = account id), appends the account (without the secret) to `accounts.json`. Only `provider: "aws"` is accepted today.

---

### `delete_cloud_account`

| | |
|---|---|
| **Rust fn** | `commands/accounts.rs` |
| **Params** | `id: String` |
| **Returns** | `Result<(), String>` |
| **Frontend call site** | `src/lib/accounts.ts: deleteCloudAccount(id)` |
| **Used by** | `AccountsScreen.tsx` delete flow (behind `ConfirmDialog`) |

Deletes the keyring entry (best-effort) and removes the account from `accounts.json`.

---

### `start_rental`

| | |
|---|---|
| **Rust fn** | `commands/rentals.rs` |
| **Params** | `account_id: String, machine_profile: String, project_name: String, vm_username: String, vm_password: String, github_repo: Option<GithubRepoSelection>, ides: Vec<Ide>, tools: Vec<ToolRequirement>, gpu: Option<GpuRentalRequest>` |
| **Returns** | `Result<RentalDto, String>` |
| **Frontend call site** | `src/services/awsRentalService.ts: AwsRentalService.createRental(req)` |
| **Used by** | `HomeScreen.tsx` "START RENTING" button |

`machine_profile` is the EC2 instance type picked from `list_instance_types`. `provision` re-checks it with `DescribeInstanceTypes` and fails the rental if the type can't run the emulator. The instance launches with nested virtualization enabled.

`gpu` is set when `machine_profile` is a single-GPU G5/G6 size (the picker marks those with a `gpu` object). `GpuRentalRequest` is `{ model, timeLimitMinutes, volumeGb, hfToken?, useSavedToken, rememberToken }`; it is validated before anything is created (`vllm::GpuRentalRequest::validate`: model id charset, 15 min to 24 h, 150 to 1000 GB, token shape). A GPU rental differs from a CPU one in these ways:

- It boots the latest Deep Learning Base OSS Nvidia Driver GPU AMI (Ubuntu 22.04) instead of stock Ubuntu, with the requested root disk (at least the image's snapshot size), and no nested virtualization.
- Before any resource is created, the "Running On-Demand G and VT instances" vCPU quota (`L-DB2E81BA`) is read. If it is too low the rental fails with an explanation and a link to the request page. If the quota can't be read, AWS's own `VcpuLimitExceeded` at launch gets the same message.
- The security group opens only port 22 to the caller's IP. The desktop and vLLM are reached through an SSH tunnel (see below).
- The instance is launched with `InstanceInitiatedShutdownBehavior=terminate`, and the playbook's first task arms `shutdown -h +N` on the VM, so it ends at the time limit even if the app is closed.
- The playbook adds an `[vllm]` phase: `uv`, a Python 3.12 environment, a pinned vLLM and a systemd service on the VM's `127.0.0.1:8000`. The Hugging Face token is passed in a private vars file (mode 0600, deleted after the run), never in the logged playbook.

Rejects the call up front if any of `tools` fails `toolchain::validate` (tool not in the allowlist, or a version outside `[A-Za-z0-9._+-]{1,40}`) — README text is untrusted and ends up in the generated playbook. Otherwise creates a `RentalRecord` (status `REQUESTED`), inserts it into the in-memory map, and returns its DTO **immediately** — then spawns `rentals::provision(...)` as a detached background task that does the actual AWS work. See [`RENTAL_LIFECYCLE.md`](RENTAL_LIFECYCLE.md) for the full provisioning sequence.

---

### `list_instance_types`

| | |
|---|---|
| **Rust fn** | `commands/rentals.rs` → `rentals::instance_types` → `aws::instance_types::list_emulator_capable` |
| **Params** | `account_id: String` |
| **Returns** | `Result<Vec<InstanceTypeOption>, String>` (`{ instanceType, vcpus, memoryGib, hourlyUsd, priceSource }`) |
| **Frontend call site** | `src/services/awsRentalService.ts: AwsRentalService.listInstanceTypes(accountId)` |
| **Used by** | `MachineProfileCard.tsx` in the repo setup form |

Lists the account region's current-generation x86_64 instance types that support nested virtualization (so the Android emulator gets `/dev/kvm`). Bare-metal types and anything under 4 vCPU / 8 GiB are left out. Each type is priced through `aws::pricing::hourly_rate` (instance + 100 GiB gp3 + public IPv4), falling back to the built-in table; a type with no known price still appears, with `hourlyUsd: null`. The results are sorted cheapest first and cached per account for an hour. If no type qualifies, the call returns an error.

---

### `get_rental`

| | |
|---|---|
| **Rust fn** | `commands/rentals.rs` |
| **Params** | `id: String` |
| **Returns** | `Result<RentalDto, String>` |
| **Frontend call site** | `src/services/awsRentalService.ts: AwsRentalService.getRental(id)` |
| **Used by** | `AwsRentalService.subscribeToRental`'s 1.5-second poll loop (there is no push/event mechanism — the frontend polls this command repeatedly while `RentalScreen` is mounted) |

Pure read from the in-memory map; errors if no rental with that id exists.

---

### `stop_rental`

| | |
|---|---|
| **Rust fn** | `commands/rentals.rs` |
| **Params** | `id: String` |
| **Returns** | `Result<RentalDto, String>` |
| **Frontend call site** | `src/services/awsRentalService.ts: AwsRentalService.stopRental(id)` |
| **Used by** | `StopRentingButton.tsx` (behind `ConfirmDialog`) |

If the rental is already `RELEASED`, returns immediately with no side effects. Otherwise flips status to `STOPPING` synchronously and returns that DTO, then spawns `rentals::stop(...)` as a detached background task to terminate the instance and release the security group.

### `list_rentals`

| | |
|---|---|
| **Rust fn** | `commands/rentals.rs` |
| **Returns** | `Result<Vec<RentalDto>, String>` |
| **Frontend call site** | `AwsRentalService.listRentals()`, via `useRentalSync` on launch |

Every rental the backend knows about, including those restored from `rentals.json` (see `rentals::restore` / `rentals::reconcile`). `RentalDto` carries `launchedAt`, `hourlyRateUsd` and `rateSource` for cost display.

---

### `refresh_rental_access`

| | |
|---|---|
| **Rust fn** | `commands/rentals.rs` |
| **Params** | `id: String` |
| **Returns** | `Result<(), String>` |
| **Used by** | The Desktop tab's Reconnect button |

Re-scopes the rental's security group (SSH + noVNC) to the caller's current public IP.

---

### `get_rental_actual_cost`

| | |
|---|---|
| **Rust fn** | `commands/rentals.rs` → `rentals::actual_cost` → `aws/cost.rs` |
| **Params** | `id: String`, `force?: bool` |
| **Returns** | `Result<ActualCost, String>` — `{ state: "available", amountUsd, throughDate }` or `{ state: "unavailable", reason }` |
| **Frontend call site** | `AwsRentalService.getActualCost()`, from `RentalActualCost` |

Billed cost from AWS Cost Explorer, filtered by the `remote-dev-machine-rental-id` tag. Each call is a **billed request ($0.01)**, so it is only made on user click and cached per rental for 1 hour (`force` bypasses the cache). Needs `ce:GetCostAndUsage`, the tag activated as a cost allocation tag in the Billing console, and data ~24 h old. The live estimate shown next to it is computed in the frontend (`src/lib/cost.ts`) from the hourly rate stored at launch (`aws/pricing.rs`: Price List API, built-in table as fallback).

---

### `detect_github_project`

| | |
|---|---|
| **Rust fn** | `commands/github.rs` |
| **Params** | `account_id: String, full_name: String, branch: String` |
| **Returns** | `Result<ProjectDetection { kind: ProjectKind, tools: Vec<ToolRequirement> }, String>` |
| **Frontend call site** | `src/lib/project.ts: detectGithubProject(...)` |
| **Used by** | `src/state/useProjectDetection.ts` (called once from `HomeScreen`), feeding `IdePicker` and `ToolchainPicker` |

Fetches `project_kind::MARKER_FILES` ∪ `toolchain::TOOLCHAIN_FILES` concurrently via the GitHub contents API (`github::fetch_repo_files`). `kind` comes from `project_kind::classify`. `tools` comes from `toolchain::detect`, which uses these sources in order, keeping the first one that names each tool:

1. **README.md**: version-manager commands (`nvm install 20`, `pyenv install 3.12.1`, `mise use node@20`, …), then prose like `Node.js 20` / `Python >= 3.11`, then bare tool names listed under a Prerequisites/Requirements-style heading, which install at `latest`.
2. **Version files**: `.tool-versions`, `mise.toml`, `.nvmrc`, `.python-version`, `go.mod`, `rust-toolchain(.toml)`, `package.json` `packageManager`/`engines`, `pubspec.yaml` `environment.flutter`.
3. **Project-kind defaults**: Flutter → `flutter@latest`; Android/React Native → `java@temurin-17`; any `package.json` → `node@lts`.

The confirmed list is passed to `start_rental` and installed on the VM by mise, as the Ansible `toolchain` phase that runs after the repo clone.

### GPU and vLLM commands

| Command | Params | Returns | Notes |
|---|---|---|---|
| `extend_rental` | `id: String, minutes: u32` | `Result<RentalDto, String>` | Re-arms the VM's shutdown timer (`shutdown -c; shutdown -h +N` over SSH) and moves `gpu.expiresAt`. At most 24 h from now. |
| `vllm_status` | `id: String` | `Result<VllmStatus { state, url }, String>` | `state` is `starting` (downloading or loading the model), `ready`, `stopped` or `failed`. Ready means `GET /v1/models` answered through the tunnel; otherwise `systemctl is-active rdm-vllm` decides. |
| `vllm_control` | `id: String, action: "start" \| "stop" \| "restart"` | `Result<(), String>` | Runs `sudo systemctl <action> rdm-vllm` over SSH. |
| `vllm_logs` | `id: String, lines: Option<u32>` | `Result<String, String>` | The service's journal, 10 to 1000 lines. |
| `has_saved_hf_token` / `forget_hf_token` | none | `bool` / `()` | The saved Hugging Face token lives in the OS keyring only. |

`RentalDto` gains `gpu` (`{ model, timeLimitMinutes, volumeGb, expiresAt }`), `autoStopped` and `vllmUrl` (`http://localhost:<port>`). For GPU rentals `connection` points at `127.0.0.1` and the local end of the desktop tunnel instead of the public IP. `list_instance_types` options gain `gpu` (`{ name, vramGib, defaultVolumeGb }` or null) and `ebsUsdPerGbHour`.

## Non-`invoke()` bridges


## What is NOT IPC

`RemoteDesktopPanel.tsx` connects **directly from the browser webview** over a raw WebSocket (`ws://<host>:<port>/`) using `@novnc/novnc`'s `RFB` client, once the rental's `connection` field is populated. For CPU rentals the host is the EC2 instance's public IP and the port is 6080; for GPU rentals it is `127.0.0.1` and the local end of the SSH tunnel. This bypasses Rust entirely — it is not a Tauri command and does not appear in `generate_handler!`.

## Related docs

- [`DOMAIN_MODEL.md`](DOMAIN_MODEL.md) — the `CloudAccount`/`ProjectInfo`/`RentalDto` types these commands exchange
- [`RENTAL_LIFECYCLE.md`](RENTAL_LIFECYCLE.md) — sequence diagrams showing these commands in context

### `check_ansible`

Takes no arguments. Returns `AnsibleStatus` (`installed`, `version`, `path`, `installCommand`, `manualHint`). Searches the inherited `PATH` plus `/opt/homebrew/bin`, `/usr/local/bin` and `~/.local/bin`, because apps launched from Finder or a desktop menu often lack them. `installCommand` is what `install_ansible` would run, or `null` when no supported installer is present.

### `install_ansible`

Takes no arguments. Runs the platform installer (`brew install ansible` on macOS; `pkexec apt-get|dnf|pacman install ansible-core`, else `pipx install ansible-core`, on Linux), emits each output line as an `ansible-setup://log` event, and returns the fresh `AnsibleStatus`. Only the "Install for me" button calls it.

## LLM deployments

"Deploy a LLM with REST API" projects. Backend: `src-tauri/src/hf.rs` and `commands/llm.rs`; frontend wrappers: `src/lib/llm.ts`.

| Command | Arguments | Returns |
| --- | --- | --- |
| `list_hf_accounts` | — | saved accounts (no tokens) |
| `add_hf_account` | `label`, `token` | the account (token is checked, then saved in the OS keychain) |
| `delete_hf_account` | `id` | — |
| `search_models` | `query` | any Hugging Face model with its type, downloads, size and gating |
| `hf_hardware` | — | GPU options with price and availability |
| `hf_active_jobs` | — | running jobs of every saved account with their hourly price, and any accounts that couldn't be asked |
| `hf_llm_status` | `accountId`, `projectId`, `apiType` | the project's job (`ready` only if its health check passes), or `null` |
| `hf_llm_start` | `accountId`, `projectId`, `apiType`, `model`, `task`, `gated`, `flavor`, `timeLimitMinutes` | the new job |
| `hf_llm_stop` / `hf_llm_logs` | `accountId`, `jobId` | — / last log lines |
| `hf_llm_chat` | `accountId`, `projectId`, `model`, `prompt` | the model's reply |
| `hf_video_submit` | `accountId`, `projectId`, `prompt`, `seconds` (1–5, or null for about 1) | the new video (`id`, `status`, `progress`, `error`) |
| `hf_video_status` | `accountId`, `projectId`, `videoId` | the video |
| `hf_video_download` | `accountId`, `projectId`, `videoId` | path of the file saved in Downloads |
| `aws_llm_chat` | `id` (rental), `prompt` | the model's reply, through the SSH tunnel |

OpenAI Standard deployments use vLLM-Omni as the API layer. `task` decides how a model is served: chat models run on plain vLLM with `--max-model-len auto`, `any-to-any` and video models with `--omni`, and anything else is refused. The one video model is `Wan-AI/Wan2.2-TI2V-5B-Diffusers`, on Hugging Face `l40sx1` only.

On AWS a deployment is a GPU rental: `start_rental` with `llmProjectId`. Hugging Face jobs are found by their `hourrig-project` label; nothing about them is stored locally.

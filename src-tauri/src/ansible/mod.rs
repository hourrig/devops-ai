pub mod setup;

use crate::project_kind::Ide;
use crate::toolchain::ToolRequirement;
use crate::vllm::ModelKind;
use serde::Deserialize;
use sha_crypt::{PasswordHasher, ShaCrypt};
use std::path::PathBuf;
use std::process::Stdio;
use tauri::{AppHandle, Emitter, Manager};
use tokio::io::{AsyncBufReadExt, BufReader};

/// A GitHub repo to clone onto the instance, resolved the same way the old
/// cloud-init `CloneSpec` was — see `rentals::provision`.
pub struct CloneSpec {
    pub url: String,
    pub branch: String,
    pub dir_name: String,
}

/// What a GPU rental adds to the playbook: a vLLM server on the VM's
/// localhost, a desktop reachable only through the SSH tunnel, and a timer
/// that shuts the VM down at the time limit.
pub struct GpuProvision {
    /// Hugging Face model id, already checked by `vllm::validate_model`.
    pub model: String,
    /// Set for LLM API deployments, which get vLLM-Omni as their API layer.
    /// None for a coding GPU rental.
    pub llm: Option<ModelKind>,
    /// For gated models. Passed to Ansible in a private vars file, never in
    /// the playbook text (which is logged).
    pub hf_token: Option<String>,
    /// Minutes until the VM powers itself off.
    pub shutdown_minutes: u32,
}

pub struct ProvisionParams<'a> {
    pub app: &'a AppHandle,
    pub rental_id: &'a str,
    pub host: &'a str,
    pub private_key_path: &'a std::path::Path,
    pub vm_username: &'a str,
    pub vm_password: &'a str,
    /// The same OpenSSH public-key line imported as the EC2 keypair —
    /// authorized for the new VM user too, so the on-demand terminal can
    /// connect as that user (not just the bootstrap `ubuntu` account
    /// Ansible itself uses).
    pub authorized_key_line: &'a str,
    /// The remote-desktop (VNC) session password — separate from the OS
    /// login password, generated the same way it always was
    /// (`ssh::generate_vnc_password`), just fed to Ansible instead of
    /// cloud-init now.
    pub vnc_password: &'a str,
    pub ides: &'a [Ide],
    /// Already checked by `toolchain::validate` in `start_rental`.
    pub tools: &'a [ToolRequirement],
    pub clone: Option<&'a CloneSpec>,
    pub gpu: Option<&'a GpuProvision>,
}

/// Hashes the VM login password in Rust (SHA-512-crypt, the format `/etc/
/// shadow` and Ansible's `user` module both expect) rather than via
/// Ansible's Jinja `password_hash` filter, which needs `passlib` installed
/// in the Python environment `ansible-playbook` runs under — this keeps
/// `ansible-core` the only external requirement. The plaintext password is
/// never templated into the generated playbook.
///
/// `sha-crypt` takes *raw* salt bytes and Base64-encodes them into the MCF
/// salt field. SHA-crypt only uses the first 16 salt characters, so the salt
/// must be exactly 12 raw bytes (-> 16 Base64 chars). A longer salt yields a
/// hash like `$6$rounds=5000$<22 chars>$...`; glibc/libxcrypt `crypt()` then
/// re-emits a truncated 16-char salt when verifying, the strings never
/// compare equal, and every login/sudo reports "incorrect password".
fn hash_password(password: &str) -> Result<String, String> {
    let salt: [u8; 12] = rand::random();
    let hash = ShaCrypt::SHA512
        .hash_password_with_salt(password.as_bytes(), &salt)
        .map_err(|e| format!("Could not hash VM password: {e:?}"))?;
    Ok(hash.as_str().to_string())
}

/// Fails fast, before any AWS spend, if Ansible can't be run. Looks in the
/// usual install locations too, not only the inherited `PATH`.
pub async fn preflight() -> Result<(), String> {
    let status = setup::command("ansible-playbook")
        .arg("--version")
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .await
        .map_err(|_| {
            "ansible-playbook not found — install Ansible (the app offers to do it on launch, or \
             run `brew install ansible` / `pipx install ansible-core`) before renting a machine"
                .to_string()
        })?;
    if !status.success() {
        return Err(
            "`ansible-playbook --version` exited with an error — check your Ansible installation"
                .to_string(),
        );
    }
    Ok(())
}

/// Writes `contents` to a new file only the current user can read.
fn write_private_file(path: &std::path::Path, contents: &str) -> Result<(), String> {
    use std::io::Write;
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    options
        .open(path)
        .and_then(|mut f| f.write_all(contents.as_bytes()))
        .map_err(|e| e.to_string())
}

fn artifact_dir(app: &AppHandle, rental_id: &str) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_local_data_dir()
        .map_err(|e| e.to_string())?
        .join("rentals")
        .join(rental_id)
        .join("ansible");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir)
}

/// Deletes the whole per-rental artifact directory (inventory + playbook) —
/// these shouldn't outlive the rental any more than the materialized SSH key
/// file does. Best-effort, called from `rentals::cleanup`.
pub fn remove_artifacts(app: &AppHandle, rental_id: &str) {
    if let Ok(dir) = app.path().app_local_data_dir() {
        let _ = std::fs::remove_dir_all(dir.join("rentals").join(rental_id));
    }
}

fn build_inventory(host: &str, key_path: &std::path::Path) -> String {
    // The key path is unquoted, so it must not contain a space — but
    // `app_local_data_dir()` on macOS resolves under `~/Library/Application
    // Support/...`, which always does. An unquoted value there breaks the
    // ini inventory parser, which then silently falls back to "only
    // implicit localhost available" — the play (`hosts: vm`) matches zero
    // hosts, every task is skipped, and `ansible-playbook` still exits 0,
    // making the whole provisioning step look like a no-op success.
    format!(
        "[vm]\n{host} ansible_user=ubuntu ansible_ssh_private_key_file=\"{key}\" ansible_ssh_common_args='-o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null'\n",
        host = host,
        key = key_path.display(),
    )
}

/// Pinned Android Studio release (Linux tarball + its published SHA-256 from
/// developer.android.com/studio). Bump both together to upgrade; the IDE's
/// own updater takes over once it's installed.
const ANDROID_STUDIO_URL: &str = "https://edgedl.me.gvt1.com/android/studio/ide-zips/2026.1.4.8/android-studio-quail4-patch1-linux.tar.gz";
const ANDROID_STUDIO_SHA256: &str =
    "25c97ca6c6b505f2a20bff962dfd28718327f61e25b09a9bc915f1dae7b1e534";

/// Playbook tasks installing the selected IDEs. Tagged `packages` so they
/// report under the existing checklist phase rather than adding a new one.
fn ide_tasks(vm_username: &str, ides: &[Ide]) -> String {
    let mut tasks = String::new();

    // Installed from Microsoft's .deb rather than by adding the APT repo
    // ourselves: the package's postinst registers that same repo with its
    // own key, and a second hand-added entry with a different `signed-by`
    // makes every later `apt update` fail with "Conflicting values".
    if ides.contains(&Ide::Vscode) {
        tasks.push_str(
            r#"
    - name: Download VS Code
      tags: [packages]
      ansible.builtin.get_url:
        url: https://update.code.visualstudio.com/latest/linux-deb-x64/stable
        dest: /tmp/vscode.deb
        mode: "0644"

    - name: Install VS Code
      tags: [packages]
      ansible.builtin.apt:
        deb: /tmp/vscode.deb
"#,
        );
    }

    if ides.contains(&Ide::AndroidStudio) {
        tasks.push_str(&format!(
            r#"
    - name: Download Android Studio
      tags: [packages]
      ansible.builtin.get_url:
        url: "{url}"
        dest: /tmp/android-studio.tar.gz
        checksum: "sha256:{sha}"
        timeout: 600
        mode: "0644"

    - name: Unpack Android Studio into /opt
      tags: [packages]
      ansible.builtin.unarchive:
        src: /tmp/android-studio.tar.gz
        dest: /opt
        remote_src: true
        creates: /opt/android-studio/bin/studio

    - name: Remove the Android Studio download
      tags: [packages]
      ansible.builtin.file:
        path: /tmp/android-studio.tar.gz
        state: absent

    - name: Put android-studio on PATH
      tags: [packages]
      ansible.builtin.file:
        src: /opt/android-studio/bin/studio
        dest: /usr/local/bin/android-studio
        state: link

    - name: Add Android Studio to the desktop menu
      tags: [packages]
      ansible.builtin.copy:
        dest: /usr/share/applications/android-studio.desktop
        mode: "0644"
        content: |
          [Desktop Entry]
          Type=Application
          Name=Android Studio
          Exec=/opt/android-studio/bin/studio %f
          Icon=/opt/android-studio/bin/studio.svg
          Categories=Development;IDE;
          Terminal=false
          StartupWMClass=jetbrains-studio

    # The emulator needs /dev/kvm, which exists because the instance was
    # launched with nested virtualization; the user still needs the KVM
    # userspace bits and access to the device node.
    - name: Install KVM for the Android emulator
      tags: [packages]
      ansible.builtin.apt:
        name:
          - qemu-kvm
          - cpu-checker
        state: present

    - name: Let the VM user use KVM
      tags: [packages]
      ansible.builtin.user:
        name: "{vm_username}"
        groups: kvm
        append: true

    # Logged rather than fatal: without KVM the emulator is unusable, but
    # the rest of the machine still is.
    - name: Check KVM acceleration
      tags: [packages]
      ansible.builtin.command: kvm-ok
      register: kvm_ok
      changed_when: false
      failed_when: false

    - name: Report KVM acceleration
      tags: [packages]
      ansible.builtin.debug:
        msg: "{{{{ kvm_ok.stdout | default('') }}}} {{{{ kvm_ok.stderr | default('') }}}}"
"#,
            url = ANDROID_STUDIO_URL,
            sha = ANDROID_STUDIO_SHA256,
            vm_username = vm_username,
        ));
    }

    tasks
}

/// Build prerequisites for tools mise compiles from source (Ruby always,
/// Python only when no precompiled build matches).
const TOOLCHAIN_BUILD_PACKAGES: &[&str] = &[
    "curl",
    "unzip",
    "xz-utils",
    "build-essential",
    "libssl-dev",
    "zlib1g-dev",
    "libffi-dev",
    "libyaml-dev",
    "libreadline-dev",
];

/// Playbook tasks installing mise for the VM user and pinning the project's
/// tools with it. Runs after the clone so mise can also honor the repo's own
/// version files. A tool that fails to install is logged but doesn't fail
/// the rental — the machine is still usable, and the user can retry with
/// `mise use` from the terminal.
fn toolchain_tasks(
    vm_username: &str,
    tools: &[ToolRequirement],
    clone: Option<&CloneSpec>,
) -> String {
    if tools.is_empty() && clone.is_none() {
        return String::new();
    }

    let home = format!("/home/{vm_username}");
    let mise = format!("{home}/.local/bin/mise");
    let build_packages = TOOLCHAIN_BUILD_PACKAGES
        .iter()
        .map(|p| format!("          - {p}"))
        .collect::<Vec<_>>()
        .join("\n");

    let mut tasks = format!(
        r#"
    - name: Install toolchain build prerequisites
      tags: [toolchain]
      ansible.builtin.apt:
        name:
{build_packages}
        state: present

    - name: Install mise
      tags: [toolchain]
      become_user: "{vm_username}"
      ansible.builtin.shell: curl -fsSL https://mise.run | sh
      args:
        creates: "{mise}"

    - name: Activate mise in interactive shells
      tags: [toolchain]
      become_user: "{vm_username}"
      ansible.builtin.lineinfile:
        path: "{home}/.bashrc"
        line: 'eval "$({mise} activate bash)"'
        create: true

    # The desktop session doesn't run a login shell, so `xstartup` sources
    # ~/.profile to hand these shims to IDEs launched from the XFCE menu.
    - name: Put mise shims on PATH for desktop apps
      tags: [toolchain]
      become_user: "{vm_username}"
      ansible.builtin.lineinfile:
        path: "{home}/.profile"
        line: 'export PATH="$HOME/.local/share/mise/shims:$HOME/.local/bin:$PATH"'
        create: true
      register: mise_profile_path

    - name: Create the mise config directory
      tags: [toolchain]
      become_user: "{vm_username}"
      ansible.builtin.file:
        path: "{home}/.config/mise"
        state: directory
        mode: "0755"

    - name: Let mise read .nvmrc / .python-version / .ruby-version / .java-version
      tags: [toolchain]
      become_user: "{vm_username}"
      ansible.builtin.copy:
        dest: "{home}/.config/mise/config.toml"
        force: false
        mode: "0644"
        content: |
          [settings]
          idiomatic_version_file_enable_tools = ["node", "python", "ruby", "java", "go"]
"#
    );

    let (system_tools, mise_tools): (Vec<&ToolRequirement>, Vec<&ToolRequirement>) = tools
        .iter()
        .partition(|t| crate::toolchain::NON_MISE_TOOLS.contains(&t.tool.as_str()));
    for t in &system_tools {
        match t.tool.as_str() {
            "postgresql" => tasks.push_str(&postgresql_tasks(vm_username, &t.version)),
            "claude-code" => tasks.push_str(&claude_code_tasks(vm_username, &t.version)),
            _ => {}
        }
    }

    if !mise_tools.is_empty() {
        let items = mise_tools
            .iter()
            .map(|t| format!("        - \"{}@{}\"", t.tool, t.version))
            .collect::<Vec<_>>()
            .join("\n");
        tasks.push_str(&format!(
            r#"
    - name: Install project tools with mise
      tags: [toolchain]
      become_user: "{vm_username}"
      environment:
        MISE_YES: "1"
      ansible.builtin.command:
        argv: ["{mise}", "use", "--global", "{{{{ item }}}}"]
      loop:
{items}
      ignore_errors: true
"#
        ));
    }

    if let Some(c) = clone {
        tasks.push_str(&format!(
            r#"
    - name: Trust the repository's mise config
      tags: [toolchain]
      become_user: "{vm_username}"
      ansible.builtin.command:
        argv: ["{mise}", "trust", "--all"]
        chdir: "{home}/Documents/Projects/{dir}"
      ignore_errors: true

    - name: Install the repository's own pinned tools
      tags: [toolchain]
      become_user: "{vm_username}"
      environment:
        MISE_YES: "1"
      ansible.builtin.command:
        argv: ["{mise}", "install"]
        chdir: "{home}/Documents/Projects/{dir}"
      ignore_errors: true
"#,
            dir = c.dir_name,
        ));
    }

    tasks.push_str(
        r#"
    - name: Restart the desktop session so it picks up mise shims
      tags: [toolchain]
      ansible.builtin.systemd:
        name: rdm-vnc.service
        state: restarted
      when: mise_profile_path is changed
"#,
    );

    tasks
}

/// PostgreSQL from the PGDG apt repo, running as a service, with a superuser
/// role and database named after the VM user so `psql` works with no flags.
/// `version` picks the major (`16`, `16.4` -> `postgresql-16`); anything else
/// installs PGDG's current release. Best-effort like the mise installs.
fn postgresql_tasks(vm_username: &str, version: &str) -> String {
    let major = version.split('.').next().unwrap_or("");
    let package = if !major.is_empty() && major.chars().all(|c| c.is_ascii_digit()) {
        format!("postgresql-{major}")
    } else {
        "postgresql".to_string()
    };
    format!(
        r#"
    - name: Add the PostgreSQL APT signing key
      tags: [toolchain]
      ansible.builtin.get_url:
        url: https://www.postgresql.org/media/keys/ACCC4CF8.asc
        dest: /etc/apt/keyrings/postgresql.asc
        mode: "0644"
      ignore_errors: true

    - name: Add the PostgreSQL APT repository
      tags: [toolchain]
      ansible.builtin.copy:
        dest: /etc/apt/sources.list.d/pgdg.list
        mode: "0644"
        content: |
          deb [signed-by=/etc/apt/keyrings/postgresql.asc] https://apt.postgresql.org/pub/repos/apt {{{{ ansible_distribution_release }}}}-pgdg main
      ignore_errors: true

    - name: Install PostgreSQL
      tags: [toolchain]
      ansible.builtin.apt:
        update_cache: true
        name:
          - {package}
          - libpq-dev
        state: present
      register: postgresql_install
      ignore_errors: true

    - name: Start PostgreSQL
      tags: [toolchain]
      ansible.builtin.systemd:
        name: postgresql
        enabled: true
        state: started
      when: postgresql_install is succeeded
      ignore_errors: true

    - name: Create a PostgreSQL superuser and database for the VM user
      tags: [toolchain]
      become_user: postgres
      ansible.builtin.shell: |
        psql -tAc "SELECT 1 FROM pg_roles WHERE rolname='{vm_username}'" | grep -q 1 || createuser --superuser "{vm_username}"
        psql -tAc "SELECT 1 FROM pg_database WHERE datname='{vm_username}'" | grep -q 1 || createdb --owner "{vm_username}" "{vm_username}"
      when: postgresql_install is succeeded
      ignore_errors: true
"#
    )
}

/// Claude Code via Anthropic's native installer, into the VM user's
/// `~/.local/bin` (already on PATH via the mise tasks). `version` is passed
/// through (`latest`, `stable` or an exact version).
fn claude_code_tasks(vm_username: &str, version: &str) -> String {
    format!(
        r#"
    - name: Install Claude Code
      tags: [toolchain]
      become_user: "{vm_username}"
      ansible.builtin.shell: curl -fsSL https://claude.ai/install.sh | bash -s {version}
      args:
        creates: "/home/{vm_username}/.local/bin/claude"
      ignore_errors: true
"#
    )
}

/// Builds the playbook as a formatted string — same technique the old
/// `aws::userdata::build_user_data` used for `#cloud-config`, new target
/// format. Task order matches the "desktop setup before clone" requirement:
/// base packages -> create user -> desktop/VNC/websockify (systemd-managed)
/// -> IDEs (+ KVM with Android Studio) -> repo clone -> toolchain.
#[cfg(test)]
fn build_playbook(
    vm_username: &str,
    password_hash: &str,
    authorized_key_line: &str,
    vnc_password: &str,
    ides: &[Ide],
    tools: &[ToolRequirement],
    clone: Option<&CloneSpec>,
) -> String {
    build_playbook_with_gpu(
        vm_username,
        password_hash,
        authorized_key_line,
        vnc_password,
        ides,
        tools,
        clone,
        None,
    )
}

#[allow(clippy::too_many_arguments)]
fn build_playbook_with_gpu(
    vm_username: &str,
    password_hash: &str,
    authorized_key_line: &str,
    vnc_password: &str,
    ides: &[Ide],
    tools: &[ToolRequirement],
    clone: Option<&CloneSpec>,
    gpu: Option<&GpuProvision>,
) -> String {
    // Desktop reachable from the internet (CPU rentals) or only from the VM
    // itself, through the SSH tunnel (GPU rentals).
    let desktop_bind = if gpu.is_some() { "127.0.0.1" } else { "0.0.0.0" };
    let autostop_task = gpu.map(autostop_task).unwrap_or_default();
    let vllm_tasks = gpu.map(vllm_tasks).unwrap_or_default();

    let clone_task = clone
        .map(|c| {
            format!(
                r#"
    - name: Clone the selected repository
      tags: [clone]
      become_user: "{vm_username}"
      environment:
        GIT_TERMINAL_PROMPT: "0"
      ansible.builtin.git:
        repo: "{url}"
        version: "{branch}"
        dest: "/home/{vm_username}/Documents/Projects/{dir}"
        depth: 1
"#,
                vm_username = vm_username,
                url = c.url,
                branch = c.branch,
                dir = c.dir_name,
            )
        })
        .unwrap_or_default();

    format!(
        r#"---
- name: Provision Remote Dev Machine
  hosts: vm
  become: true
  gather_facts: true

  tasks:{autostop_task}
    - name: Update apt cache and install base packages
      tags: [base]
      ansible.builtin.apt:
        update_cache: true
        name:
          - xfce4
          - xfce4-goodies
          - dbus-x11
          - tigervnc-standalone-server
          - novnc
          - python3-websockify
          - git

    # Ubuntu 22.04's `firefox` apt package is only a shim that installs the
    # snap, which can't open the VNC display (see xstartup below). Install
    # the real .deb from Mozilla's APT repo instead, pinned above the shim.
    - name: Add Mozilla's APT signing key
      tags: [base]
      ansible.builtin.get_url:
        url: https://packages.mozilla.org/apt/repo-signing-key.gpg
        dest: /etc/apt/keyrings/packages.mozilla.org.asc
        mode: "0644"

    - name: Add Mozilla's APT repository
      tags: [base]
      ansible.builtin.copy:
        dest: /etc/apt/sources.list.d/mozilla.list
        mode: "0644"
        content: |
          deb [signed-by=/etc/apt/keyrings/packages.mozilla.org.asc] https://packages.mozilla.org/apt mozilla main

    - name: Prefer Mozilla's Firefox over the Ubuntu snap shim
      tags: [base]
      ansible.builtin.copy:
        dest: /etc/apt/preferences.d/mozilla
        mode: "0644"
        content: |
          Package: *
          Pin: origin packages.mozilla.org
          Pin-Priority: 1000

    - name: Install Firefox
      tags: [base]
      ansible.builtin.apt:
        update_cache: true
        name: firefox

    - name: Create the VM login user
      tags: [user]
      ansible.builtin.user:
        name: "{vm_username}"
        groups: sudo
        append: true
        shell: /bin/bash
        password: "{password_hash}"
        create_home: true

    - name: Create ~/.ssh for the VM user
      tags: [user]
      ansible.builtin.file:
        path: "/home/{vm_username}/.ssh"
        state: directory
        owner: "{vm_username}"
        group: "{vm_username}"
        mode: "0700"

    - name: Authorize the rental's SSH key for the VM user
      tags: [user]
      ansible.builtin.copy:
        dest: "/home/{vm_username}/.ssh/authorized_keys"
        owner: "{vm_username}"
        group: "{vm_username}"
        mode: "0600"
        content: |
          {authorized_key_line}

    - name: Create ~/.vnc for the VM user
      tags: [desktop]
      ansible.builtin.file:
        path: "/home/{vm_username}/.vnc"
        state: directory
        owner: "{vm_username}"
        group: "{vm_username}"
        mode: "0700"

    - name: Write the VNC password file
      tags: [desktop]
      ansible.builtin.shell: |
        echo "{vnc_password}" | vncpasswd -f > /home/{vm_username}/.vnc/passwd
      args:
        creates: "/home/{vm_username}/.vnc/passwd"

    - name: Fix ownership/permissions on the VNC password file
      tags: [desktop]
      ansible.builtin.file:
        path: "/home/{vm_username}/.vnc/passwd"
        owner: "{vm_username}"
        group: "{vm_username}"
        mode: "0600"

    - name: Write the VNC xstartup script
      tags: [desktop]
      ansible.builtin.copy:
        dest: "/home/{vm_username}/.vnc/xstartup"
        owner: "{vm_username}"
        group: "{vm_username}"
        mode: "0755"
        content: |
          #!/bin/sh
          # Snap apps remap $HOME, so without an explicit XAUTHORITY they
          # can't find the X cookie and fail with "cannot open display".
          export XAUTHORITY="$HOME/.Xauthority"
          [ -r "$HOME/.profile" ] && . "$HOME/.profile"
          exec startxfce4

    - name: Install the systemd unit for the VNC session
      tags: [desktop]
      ansible.builtin.copy:
        dest: /etc/systemd/system/rdm-vnc.service
        mode: "0644"
        content: |
          [Unit]
          Description=Remote Dev Machine VNC session
          After=network.target

          [Service]
          Type=forking
          User={vm_username}
          WorkingDirectory=/home/{vm_username}
          ExecStart=/usr/bin/vncserver :1 -geometry 1600x900 -depth 24 -localhost yes
          ExecStop=/usr/bin/vncserver -kill :1
          Restart=on-failure

          [Install]
          WantedBy=multi-user.target

    - name: Install the systemd unit for websockify
      tags: [desktop]
      ansible.builtin.copy:
        dest: /etc/systemd/system/rdm-websockify.service
        mode: "0644"
        content: |
          [Unit]
          Description=Remote Dev Machine noVNC websockify bridge
          After=rdm-vnc.service
          Requires=rdm-vnc.service

          [Service]
          Type=simple
          ExecStart=/usr/bin/websockify {desktop_bind}:6080 localhost:5901 --web=/usr/share/novnc/
          Restart=on-failure

          [Install]
          WantedBy=multi-user.target

    - name: Enable and start the VNC and websockify services
      tags: [desktop]
      ansible.builtin.systemd:
        name: "{{{{ item }}}}"
        daemon_reload: true
        enabled: true
        state: started
      loop:
        - rdm-vnc.service
        - rdm-websockify.service
{vllm_tasks}{ide_tasks}{clone_task}{toolchain_tasks}"#,
        vm_username = vm_username,
        password_hash = password_hash,
        authorized_key_line = authorized_key_line,
        vnc_password = vnc_password,
        desktop_bind = desktop_bind,
        autostop_task = autostop_task,
        vllm_tasks = vllm_tasks,
        ide_tasks = ide_tasks(vm_username, ides),
        clone_task = clone_task,
        toolchain_tasks = toolchain_tasks(vm_username, tools, clone),
    )
}

/// Pinned so a new vLLM release can't change what a rental installs. vLLM
/// needs Python 3.11 or newer; Ubuntu 22.04 ships 3.10, so it gets its own
/// environment built by `uv`.
pub const VLLM_VERSION: &str = "0.35.0";
/// vLLM-Omni releases pair with one vLLM release, and there is no final one for
/// `VLLM_VERSION` yet, so deployments with it install this pair.
const OMNI_VERSION: &str = "0.34.0";
const VLLM_PYTHON: &str = "3.12";

/// First task of a GPU playbook, so the timer is armed even if a later task
/// fails. It runs inside the VM, so the VM powers off with the app closed or
/// the laptop asleep; the instance is launched with
/// `InstanceInitiatedShutdownBehavior=terminate`.
fn autostop_task(gpu: &GpuProvision) -> String {
    format!(
        r#"
    - name: Arm the automatic shutdown timer
      tags: [autostop]
      ansible.builtin.command: shutdown -h +{minutes}
"#,
        minutes = gpu.shutdown_minutes.max(1),
    )
}

fn vllm_tasks(gpu: &GpuProvision) -> String {
    let token_line = if gpu.hf_token.is_some() {
        "          HF_TOKEN={{ hf_token }}\n"
    } else {
        ""
    };
    let packages = match gpu.llm {
        Some(_) => format!("vllm=={OMNI_VERSION} vllm-omni=={OMNI_VERSION}"),
        None => format!("vllm=={VLLM_VERSION}"),
    };
    let serve_args = match gpu.llm {
        Some(ModelKind::Omni | ModelKind::Video) => "--omni",
        // Without this vLLM asks for the model's full context length, and
        // quits if the GPU can't hold it.
        Some(ModelKind::Chat) | None => "--max-model-len auto",
    };
    format!(
        r#"
    - name: Install uv
      tags: [vllm]
      ansible.builtin.shell: curl -LsSf https://astral.sh/uv/install.sh | env UV_UNMANAGED_INSTALL=/usr/local/bin sh
      args:
        creates: /usr/local/bin/uv

    - name: Create the vLLM Python environment
      tags: [vllm]
      ansible.builtin.command: uv venv --python {python} /opt/vllm
      args:
        creates: /opt/vllm/bin/python

    - name: Install vLLM
      tags: [vllm]
      ansible.builtin.command: uv pip install --python /opt/vllm/bin/python {packages}
      args:
        creates: /opt/vllm/bin/vllm

    - name: Create the model cache
      tags: [vllm]
      ansible.builtin.file:
        path: /opt/hf-cache
        state: directory
        owner: ubuntu
        mode: "0755"

    - name: Write the vLLM environment file
      tags: [vllm]
      no_log: true
      ansible.builtin.copy:
        dest: /etc/rdm-vllm.env
        mode: "0600"
        content: |
          HF_HOME=/opt/hf-cache
{token_line}
    - name: Install the systemd unit for vLLM
      tags: [vllm]
      ansible.builtin.copy:
        dest: /etc/systemd/system/rdm-vllm.service
        mode: "0644"
        content: |
          [Unit]
          Description=Remote Dev Machine vLLM server
          After=network-online.target
          Wants=network-online.target

          [Service]
          Type=simple
          User=ubuntu
          EnvironmentFile=/etc/rdm-vllm.env
          ExecStart=/opt/vllm/bin/vllm serve {model} --host 127.0.0.1 --port 8000 {serve_args}
          Restart=on-failure
          RestartSec=10

          [Install]
          WantedBy=multi-user.target

    - name: Enable and start vLLM
      tags: [vllm]
      ansible.builtin.systemd:
        name: rdm-vllm.service
        daemon_reload: true
        enabled: true
        state: started
"#,
        python = VLLM_PYTHON,
        packages = packages,
        serve_args = serve_args,
        model = gpu.model,
        token_line = token_line,
    )
}

#[derive(Deserialize)]
struct NdjsonEvent {
    #[serde(default)]
    event: String,
    #[serde(default)]
    task: String,
    #[serde(default)]
    tags: Vec<String>,
}

/// Maps a playbook task's tags to the coarse phase the UI checklist tracks.
fn phase_for_tags(tags: &[String]) -> Option<&'static str> {
    for tag in tags {
        match tag.as_str() {
            "user" => return Some("user"),
            "desktop" => return Some("desktop"),
            "packages" => return Some("packages"),
            "clone" => return Some("clone"),
            "toolchain" => return Some("toolchain"),
            "vllm" => return Some("vllm"),
            _ => {}
        }
    }
    None
}

/// Generates the inventory + playbook, then runs `ansible-playbook`,
/// streaming each NDJSON line from the bundled callback plugin as a
/// `rental://{id}/log` event, and each recognized task-lifecycle event as a
/// `rental://{id}/step` event. `StrictHostKeyChecking=no` (set on the
/// inventory line) is a deliberate, scoped trust relaxation — this is a
/// freshly created, single-purpose instance with no prior host key to check.
pub async fn provision(params: ProvisionParams<'_>) -> Result<(), String> {
    let dir = artifact_dir(params.app, params.rental_id)?;
    let inventory_path = dir.join("inventory.ini");
    let playbook_path = dir.join("playbook.yml");

    std::fs::write(
        &inventory_path,
        build_inventory(params.host, params.private_key_path),
    )
    .map_err(|e| e.to_string())?;

    let password_hash = hash_password(params.vm_password)?;
    let playbook = build_playbook_with_gpu(
        params.vm_username,
        &password_hash,
        params.authorized_key_line,
        params.vnc_password,
        params.ides,
        params.tools,
        params.clone,
        params.gpu,
    );
    std::fs::write(&playbook_path, &playbook).map_err(|e| e.to_string())?;

    let log_topic = format!("rental://{}/log", params.rental_id);
    let step_topic = format!("rental://{}/step", params.rental_id);

    for line in std::iter::once(format!(
        "--- ansible playbook for rental {} ({}) ---",
        params.rental_id,
        playbook_path.display(),
    ))
    .chain(playbook.lines().map(str::to_string))
    .chain(std::iter::once("--- end playbook ---".to_string()))
    {
        #[cfg(debug_assertions)]
        eprintln!("{line}");

        let _ = params.app.emit(&log_topic, &line);
        crate::rentals::append_log_line(params.app, params.rental_id, line).await;
    }

    let callback_dir = params
        .app
        .path()
        .resource_dir()
        .map_err(|e| e.to_string())?
        .join("ansible")
        .join("callback_plugins");

    // Secrets that must stay out of the (logged) playbook text go in a
    // private vars file, deleted as soon as ansible-playbook exits.
    let vars_path = dir.join("secret-vars.json");
    let hf_token = params.gpu.and_then(|g| g.hf_token.as_deref());
    if let Some(token) = hf_token {
        write_private_file(&vars_path, &serde_json::json!({ "hf_token": token }).to_string())?;
    }

    let mut command = setup::command("ansible-playbook");
    command.arg("-i").arg(&inventory_path).arg(&playbook_path);
    if hf_token.is_some() {
        command.arg("-e").arg(format!("@{}", vars_path.display()));
    }
    let spawned = command
        .env("ANSIBLE_HOST_KEY_CHECKING", "False")
        .env("ANSIBLE_STDOUT_CALLBACK", "rdm_ndjson")
        .env("ANSIBLE_CALLBACK_PLUGINS", &callback_dir)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn();
    let mut child = match spawned {
        Ok(child) => child,
        Err(e) => {
            let _ = std::fs::remove_file(&vars_path);
            return Err(format!("Could not start ansible-playbook: {e}"));
        }
    };

    let stdout = child
        .stdout
        .take()
        .ok_or("ansible-playbook had no stdout")?;
    let mut lines = BufReader::new(stdout).lines();

    while let Ok(Some(line)) = lines.next_line().await {
        #[cfg(debug_assertions)]
        eprintln!("{line}");

        let _ = params.app.emit(&log_topic, &line);
        crate::rentals::append_log_line(params.app, params.rental_id, line.clone()).await;

        if let Ok(event) = serde_json::from_str::<NdjsonEvent>(&line) {
            if let Some(phase) = phase_for_tags(&event.tags) {
                let _ = params.app.emit(
                    &step_topic,
                    serde_json::json!({
                        "phase": phase,
                        "task": event.task,
                        "state": event.event,
                    }),
                );
            }
        }
    }

    let status = child
        .wait()
        .await
        .map_err(|e| format!("Could not wait on ansible-playbook: {e}"));
    let _ = std::fs::remove_file(&vars_path);
    let status = status?;

    if !status.success() {
        return Err(format!(
            "ansible-playbook exited with status {status} — see provisioning logs for details"
        ));
    }

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use std::process::Command as StdCommand;

    /// Runs `ansible-playbook --syntax-check` on a generated playbook (a
    /// malformed one once failed every rental with exit code 4). Skips
    /// gracefully if `ansible-playbook` isn't on PATH, so this never becomes
    /// a hard CI dependency.
    fn syntax_check(playbook: &str) {
        if StdCommand::new("ansible-playbook")
            .arg("--version")
            .output()
            .is_err()
        {
            eprintln!("skipping: ansible-playbook not on PATH");
            return;
        }

        let mut file = tempfile_path();
        write!(file.1, "{playbook}").unwrap();
        drop(file.1);

        let output = StdCommand::new("ansible-playbook")
            .arg("--syntax-check")
            .arg(&file.0)
            .output()
            .expect("failed to run ansible-playbook");

        assert!(
            output.status.success(),
            "generated playbook failed --syntax-check:\nstdout: {}\nstderr: {}\n---\n{playbook}",
            String::from_utf8_lossy(&output.stdout),
            String::from_utf8_lossy(&output.stderr),
        );
    }

    fn tempfile_path() -> (PathBuf, std::fs::File) {
        let path =
            std::env::temp_dir().join(format!("rdm-playbook-test-{}.yml", uuid::Uuid::new_v4()));
        let file = std::fs::File::create(&path).unwrap();
        (path, file)
    }

    /// Regression test for a real bug: a salt longer than 16 chars in the
    /// stored hash made every VM login/sudo fail with "incorrect password",
    /// since `crypt()` truncates the salt and its output no longer matches.
    #[test]
    fn password_hash_salt_is_crypt_compatible() {
        let hash = hash_password("s3cret!").unwrap();
        let fields: Vec<&str> = hash.split('$').collect();
        // ["", "6", "rounds=5000", salt, digest]
        assert_eq!(fields.len(), 5, "unexpected hash shape: {hash}");
        assert_eq!(fields[1], "6");
        assert_eq!(fields[3].len(), 16, "salt must be exactly 16 chars: {hash}");
        assert_eq!(fields[4].len(), 86);
    }

    fn gpu(token: Option<&str>) -> GpuProvision {
        GpuProvision {
            model: "Qwen/Qwen2.5-1.5B-Instruct".to_string(),
            llm: None,
            hf_token: token.map(str::to_string),
            shutdown_minutes: 120,
        }
    }

    #[test]
    fn gpu_playbook_arms_the_timer_first_and_serves_vllm_on_localhost() {
        let hash = hash_password("s3cret!").unwrap();
        let g = gpu(None);
        let playbook = build_playbook_with_gpu(
            "dev", &hash, "ssh-ed25519 AAAA... key", "vncpass", &[], &[], None, Some(&g),
        );
        syntax_check(&playbook);
        let timer = playbook.find("shutdown -h +120").unwrap();
        let first_package = playbook.find("Update apt cache").unwrap();
        assert!(timer < first_package, "the timer must be the first task");
        assert!(playbook.contains("--host 127.0.0.1 --port 8000"));
        assert!(playbook.contains("vllm serve Qwen/Qwen2.5-1.5B-Instruct"));
        assert!(playbook.contains(&format!("vllm=={VLLM_VERSION}")));
        assert!(playbook.contains("uv venv --python 3.12"));
        // The desktop is reachable only through the tunnel.
        assert!(playbook.contains("websockify 127.0.0.1:6080"));
        assert!(!playbook.contains("0.0.0.0:6080"));
    }

    #[test]
    fn llm_deployments_get_vllm_omni_as_the_api_layer() {
        let chat = vllm_tasks(&GpuProvision {
            llm: Some(ModelKind::Chat),
            ..gpu(None)
        });
        assert!(chat.contains("vllm==0.34.0 vllm-omni==0.34.0"));
        assert!(chat.contains("--port 8000 --max-model-len auto"));
        let omni = vllm_tasks(&GpuProvision {
            llm: Some(ModelKind::Omni),
            ..gpu(None)
        });
        assert!(omni.contains("--port 8000 --omni"));
        assert!(!vllm_tasks(&gpu(None)).contains("vllm-omni"));
    }

    #[test]
    fn gpu_playbook_never_contains_the_hugging_face_token() {
        let hash = hash_password("s3cret!").unwrap();
        let g = gpu(Some("hf_supersecret"));
        let playbook = build_playbook_with_gpu(
            "dev", &hash, "ssh-ed25519 AAAA... key", "vncpass", &[], &[], None, Some(&g),
        );
        syntax_check(&playbook);
        assert!(!playbook.contains("hf_supersecret"));
        assert!(playbook.contains("HF_TOKEN={{ hf_token }}"));
        assert!(playbook.contains("no_log: true"));
        // Without a token the line is absent.
        let without = build_playbook_with_gpu(
            "dev", &hash, "ssh-ed25519 AAAA... key", "vncpass", &[], &[], None, Some(&gpu(None)),
        );
        assert!(!without.contains("HF_TOKEN"));
    }

    #[test]
    fn cpu_playbook_is_unchanged_by_the_gpu_options() {
        let hash = hash_password("s3cret!").unwrap();
        let playbook = build_playbook("dev", &hash, "ssh-ed25519 AAAA... key", "vncpass", &[], &[], None);
        assert!(playbook.contains("websockify 0.0.0.0:6080"));
        assert!(!playbook.contains("vllm"));
        assert!(!playbook.contains("shutdown -h"));
    }

    #[test]
    fn minimal_playbook_is_valid_yaml() {
        let hash = hash_password("s3cret!").unwrap();
        let playbook = build_playbook(
            "dev",
            &hash,
            "ssh-ed25519 AAAA... key",
            "vncpass",
            &[],
            &[],
            None,
        );
        assert!(!playbook.contains("qemu-kvm"));
        syntax_check(&playbook);
    }

    #[test]
    fn kvm_is_set_up_only_with_android_studio() {
        let hash = hash_password("s3cret!").unwrap();
        let build = |ides: &[Ide]| {
            build_playbook("dev", &hash, "ssh-ed25519 AAAA... key", "vncpass", ides, &[], None)
        };
        assert!(!build(&[Ide::Vscode]).contains("qemu-kvm"));
        let android = build(&[Ide::AndroidStudio]);
        assert!(android.contains("qemu-kvm"));
        assert!(android.contains("groups: kvm"));
        assert!(android.contains("name: \"dev\"\n        groups: kvm"));
        assert!(android.contains("{{ kvm_ok.stdout"));
    }

    #[test]
    fn postgresql_and_claude_code_get_their_own_tasks_not_mise() {
        let hash = hash_password("s3cret!").unwrap();
        let tool = |tool: &str, version: &str| ToolRequirement {
            tool: tool.to_string(),
            version: version.to_string(),
            source: crate::toolchain::ToolSource::User,
        };
        let playbook = build_playbook(
            "dev",
            &hash,
            "ssh-ed25519 AAAA... key",
            "vncpass",
            &[],
            &[
                tool("node", "20"),
                tool("postgresql", "16.4"),
                tool("claude-code", "latest"),
            ],
            None,
        );
        assert!(playbook.contains("- \"node@20\""));
        assert!(!playbook.contains("postgresql@"));
        assert!(!playbook.contains("claude-code@"));
        assert!(playbook.contains("- postgresql-16\n"));
        assert!(playbook.contains("createuser --superuser \"dev\""));
        assert!(playbook.contains("install.sh | bash -s latest"));
        assert!(playbook.contains("{{ ansible_distribution_release }}-pgdg"));
        syntax_check(&playbook);
    }

    #[test]
    fn postgresql_without_numeric_version_installs_current_release() {
        assert!(postgresql_tasks("dev", "latest").contains("- postgresql\n"));
    }

    #[test]
    fn full_playbook_with_ides_tools_and_clone_is_valid_yaml() {
        let hash = hash_password("s3cret!").unwrap();
        let clone = CloneSpec {
            url: "https://x-access-token:tok@github.com/example/repo.git".to_string(),
            branch: "main".to_string(),
            dir_name: "repo".to_string(),
        };
        let playbook = build_playbook(
            "dev",
            &hash,
            "ssh-ed25519 AAAA... key",
            "vncpass",
            &[Ide::Vscode, Ide::AndroidStudio],
            &[
                ToolRequirement {
                    tool: "node".to_string(),
                    version: "20".to_string(),
                    source: crate::toolchain::ToolSource::Readme,
                },
                ToolRequirement {
                    tool: "java".to_string(),
                    version: "temurin-17".to_string(),
                    source: crate::toolchain::ToolSource::KindDefault,
                },
            ],
            Some(&clone),
        );
        syntax_check(&playbook);
    }
}

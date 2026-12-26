//! SSH local port forwarding for GPU rentals.
//!
//! The VM's security group opens only port 22. The remote desktop (noVNC's
//! websockify on 6080) and vLLM (8000) listen on the VM's localhost, and this
//! module forwards them to `127.0.0.1` ports on the user's computer through
//! one long-lived SSH connection.

use crate::ssh::{self, AcceptAllHandler};
use russh::client::Handle;
use serde::Serialize;
use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;
use tauri::{AppHandle, Manager};
use tokio::net::TcpListener;
use tokio::sync::Mutex;
use tokio::task::JoinHandle;

/// The user the tunnel logs in as: the account the rental's key is imported
/// for, which exists before Ansible runs.
const TUNNEL_USER: &str = "ubuntu";

#[derive(Clone, Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ForwardedPort {
    /// Port on the VM's localhost.
    pub remote: u16,
    /// Port on the user's computer, bound to 127.0.0.1.
    pub local: u16,
}

struct TunnelSet {
    ports: Vec<ForwardedPort>,
    tasks: Vec<JoinHandle<()>>,
}

#[derive(Default)]
pub struct TunnelState(Mutex<HashMap<String, TunnelSet>>);

fn state(app: &AppHandle) -> tauri::State<'_, TunnelState> {
    app.state::<TunnelState>()
}

/// A connection that is reopened when it has dropped.
struct Shared {
    host: String,
    key_pem: String,
    handle: Mutex<Option<Handle<AcceptAllHandler>>>,
}

impl Shared {
    async fn ensure_connected(&self) -> Result<(), String> {
        let mut guard = self.handle.lock().await;
        if guard.as_ref().is_some_and(|h| !h.is_closed()) {
            return Ok(());
        }
        *guard = Some(ssh::connect_persistent(&self.host, TUNNEL_USER, &self.key_pem).await?);
        Ok(())
    }

    /// Opens a channel to `remote_port` on the VM, reconnecting once if the
    /// connection had dropped.
    async fn open_channel(
        &self,
        remote_port: u16,
    ) -> Result<russh::Channel<russh::client::Msg>, String> {
        for attempt in 0..2 {
            self.ensure_connected().await?;
            let result = {
                let guard = self.handle.lock().await;
                let handle = guard.as_ref().ok_or("SSH connection missing")?;
                handle
                    .channel_open_direct_tcpip("127.0.0.1", u32::from(remote_port), "127.0.0.1", 0)
                    .await
            };
            match result {
                Ok(channel) => return Ok(channel),
                Err(e) if attempt == 0 => {
                    eprintln!("tunnel: channel to {remote_port} failed ({e}); reconnecting");
                    *self.handle.lock().await = None;
                }
                Err(e) => return Err(format!("Could not open a tunnel channel: {e}")),
            }
        }
        Err("Could not open a tunnel channel".to_string())
    }
}

/// Binds `127.0.0.1:preferred`, or any free port when that one is taken.
pub async fn bind_local(preferred: u16) -> Result<TcpListener, String> {
    match TcpListener::bind(("127.0.0.1", preferred)).await {
        Ok(listener) => Ok(listener),
        Err(_) => TcpListener::bind(("127.0.0.1", 0))
            .await
            .map_err(|e| format!("Could not open a local port: {e}")),
    }
}

/// Opens the forwards `(remote port, preferred local port)` for a rental,
/// replacing any tunnel it already had, and returns the ports actually bound.
pub async fn open(
    app: &AppHandle,
    rental_id: &str,
    host: &str,
    forwards: &[(u16, u16)],
) -> Result<Vec<ForwardedPort>, String> {
    close(app, rental_id).await;

    let key_pem = ssh::load_private_key(rental_id)?;
    let shared = Arc::new(Shared {
        host: host.to_string(),
        key_pem,
        handle: Mutex::new(None),
    });
    // Fail now, not on the first user click, if the VM can't be reached.
    shared.ensure_connected().await?;

    let mut ports = Vec::new();
    let mut tasks = Vec::new();
    for (remote, preferred) in forwards {
        let listener = bind_local(*preferred).await?;
        let local = listener.local_addr().map_err(|e| e.to_string())?.port();
        ports.push(ForwardedPort { remote: *remote, local });
        let shared = shared.clone();
        let remote = *remote;
        tasks.push(tokio::spawn(async move {
            while let Ok((mut socket, _)) = listener.accept().await {
                let shared = shared.clone();
                tokio::spawn(async move {
                    match shared.open_channel(remote).await {
                        Ok(channel) => {
                            let mut stream = channel.into_stream();
                            let _ = tokio::io::copy_bidirectional(&mut socket, &mut stream).await;
                        }
                        Err(e) => eprintln!("tunnel to {remote}: {e}"),
                    }
                });
            }
        }));
    }

    // Reconnect in the background so the first request after a network blip
    // doesn't pay for it.
    let watcher_shared = shared.clone();
    tasks.push(tokio::spawn(async move {
        loop {
            tokio::time::sleep(Duration::from_secs(10)).await;
            if let Err(e) = watcher_shared.ensure_connected().await {
                eprintln!("tunnel: reconnect failed: {e}");
            }
        }
    }));

    state(app).0.lock().await.insert(
        rental_id.to_string(),
        TunnelSet {
            ports: ports.clone(),
            tasks,
        },
    );
    Ok(ports)
}

/// The local ports of a rental's open tunnel, if any.
pub async fn ports(app: &AppHandle, rental_id: &str) -> Option<Vec<ForwardedPort>> {
    state(app)
        .0
        .lock()
        .await
        .get(rental_id)
        .map(|set| set.ports.clone())
}

/// Stops forwarding and drops the SSH connection.
pub async fn close(app: &AppHandle, rental_id: &str) {
    if let Some(set) = state(app).0.lock().await.remove(rental_id) {
        for task in set.tasks {
            task.abort();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn falls_back_to_a_free_port_when_the_preferred_one_is_taken() {
        let taken = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let taken_port = taken.local_addr().unwrap().port();
        let chosen = bind_local(taken_port).await.unwrap();
        let chosen_port = chosen.local_addr().unwrap().port();
        assert_ne!(chosen_port, taken_port);
        assert!(chosen.local_addr().unwrap().ip().is_loopback());
    }

    #[tokio::test]
    async fn uses_the_preferred_port_when_it_is_free() {
        let probe = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let port = probe.local_addr().unwrap().port();
        drop(probe);
        let chosen = bind_local(port).await.unwrap();
        assert_eq!(chosen.local_addr().unwrap().port(), port);
    }
}

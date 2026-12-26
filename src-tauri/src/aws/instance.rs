use aws_sdk_ec2::types::{
    BlockDeviceMapping, CpuOptionsRequest, EbsBlockDevice, InstanceNetworkInterfaceSpecification,
    InstanceStateName, InstanceType, NestedVirtualizationSpecification, ResourceType, ShutdownBehavior,
    Tag, TagSpecification, VolumeType,
};
use aws_sdk_ec2::error::ProvideErrorMetadata;
use aws_sdk_ec2::Client;
use std::future::Future;
use std::net::ToSocketAddrs;
use std::time::{Duration, Instant};
use tokio::net::TcpStream;

use super::network::LaunchSubnet;

/// Root volume size in GiB. Canonical's Ubuntu AMIs default to 8 GiB, which
/// isn't enough once a cloned repo, its build artifacts, and any package
/// manager caches land on the same disk.
pub const ROOT_VOLUME_GB: i32 = 100;

/// GPU machines boot the Deep Learning AMI, whose snapshot is large, and the
/// vLLM environment plus model weights go on the same disk.
pub const GPU_DEFAULT_VOLUME_GB: i32 = 200;
pub const GPU_MIN_VOLUME_GB: i32 = 150;
pub const GPU_MAX_VOLUME_GB: i32 = 1000;

/// Rentals created before the instance-type picker stored the profile id
/// `"standard"` instead of an EC2 instance type.
const LEGACY_STANDARD_PROFILE: &str = "standard";
const LEGACY_STANDARD_INSTANCE_TYPE: &str = "m5.2xlarge";

/// The EC2 instance type a rental's stored `machine_profile` refers to.
pub fn instance_type_for(machine_profile: &str) -> &str {
    if machine_profile == LEGACY_STANDARD_PROFILE {
        LEGACY_STANDARD_INSTANCE_TYPE
    } else {
        machine_profile
    }
}

/// Why AWS refused a launch.
#[derive(Clone, Debug, PartialEq)]
pub enum LaunchError {
    /// The zone doesn't offer this instance type.
    ZoneUnsupported,
    /// The zone offers the type but has none free right now.
    NoCapacity,
    /// Anything else. Another zone wouldn't help.
    Other(String),
}

/// Sorts a refusal by AWS error code. `Unsupported` also covers bad launch
/// configurations, so only the ones about the zone count as zone refusals.
fn classify_launch_error(code: Option<&str>, message: Option<&str>, detail: String) -> LaunchError {
    match code {
        Some("InsufficientInstanceCapacity") => LaunchError::NoCapacity,
        Some("Unsupported") if message.is_some_and(|m| m.contains("Availability Zone")) => {
            LaunchError::ZoneUnsupported
        }
        _ => LaunchError::Other(detail),
    }
}

/// Runs `launch` on each subnet in turn until one succeeds. Moves on only when
/// the zone itself is the problem; in both of those cases AWS created nothing,
/// so trying again can't leave a second machine running.
pub async fn launch_in_first_working_zone<F, Fut>(
    subnets: &[LaunchSubnet],
    instance_type: &str,
    region: &str,
    mut launch: F,
) -> Result<String, String>
where
    F: FnMut(LaunchSubnet) -> Fut,
    Fut: Future<Output = Result<String, LaunchError>>,
{
    let mut full_zones = Vec::new();
    for subnet in subnets {
        match launch(subnet.clone()).await {
            Ok(instance_id) => return Ok(instance_id),
            Err(LaunchError::ZoneUnsupported) => {}
            Err(LaunchError::NoCapacity) => full_zones.push(subnet.zone.as_str()),
            Err(LaunchError::Other(e)) => return Err(e),
        }
    }
    Err(if full_zones.is_empty() {
        explain_no_zone(instance_type, region)
    } else {
        explain_no_capacity(instance_type, &full_zones)
    })
}

/// The message shown when none of the network's zones offer the type.
pub fn explain_no_zone(instance_type: &str, region: &str) -> String {
    format!(
        "{instance_type} isn't available in any zone your network covers in {region}. Pick \
         another machine or region. No machine was started."
    )
}

fn explain_no_capacity(instance_type: &str, zones: &[&str]) -> String {
    format!(
        "AWS has no free {instance_type} machines right now in {}. Try again later, or pick \
         another machine or region. No machine was started.",
        zones.join(", ")
    )
}

#[allow(clippy::too_many_arguments)]
pub async fn launch_instance(
    ec2: &Client,
    ami_id: &str,
    root_device_name: &str,
    root_volume_gb: i32,
    instance_type: &str,
    nested_virtualization: bool,
    // GPU rentals: a shutdown from inside the VM (the auto-stop timer)
    // terminates the instance instead of leaving it stopped and billing for
    // its disk.
    terminate_on_shutdown: bool,
    subnet_id: &str,
    security_group_id: &str,
    rental_id: &str,
    key_name: &str,
) -> Result<String, LaunchError> {
    let nic = InstanceNetworkInterfaceSpecification::builder()
        .device_index(0)
        .subnet_id(subnet_id)
        .groups(security_group_id)
        .associate_public_ip_address(true)
        .build();

    let name_tag = Tag::builder()
        .key("Name")
        .value(format!("rdm-rental-{rental_id}"))
        .build();
    let rental_tag = Tag::builder()
        .key("remote-dev-machine-rental-id")
        .value(rental_id)
        .build();

    let instance_tags = TagSpecification::builder()
        .resource_type(ResourceType::Instance)
        .tags(name_tag.clone())
        .tags(rental_tag.clone())
        .build();

    // `RunInstances` also creates the root EBS volume, and some accounts
    // enforce a tag condition on resource creation (e.g. "every created
    // resource must carry this tag"). Tagging only the instance leaves the
    // volume untagged, which can make that condition deny just the volume
    // half of the launch — the instance comes up, but its root volume never
    // actually gets created ("the volume ... does not exist" in the console).
    let volume_tags = TagSpecification::builder()
        .resource_type(ResourceType::Volume)
        .tags(name_tag)
        .tags(rental_tag)
        .build();

    // Overrides the AMI's default (8 GiB for stock Ubuntu images) — cloning a
    // repo plus its build artifacts/package caches doesn't fit in that.
    // `delete_on_termination` is set explicitly here rather than relying on
    // the AMI's own default, so the volume is guaranteed to go away with the
    // instance regardless of what any future AMI ships.
    let root_volume = BlockDeviceMapping::builder()
        .device_name(root_device_name)
        .ebs(
            EbsBlockDevice::builder()
                .volume_size(root_volume_gb)
                .volume_type(VolumeType::Gp3)
                .delete_on_termination(true)
                .build(),
        )
        .build();

    let mut request = ec2
        .run_instances()
        .image_id(ami_id)
        .instance_type(InstanceType::from(instance_type))
        .min_count(1)
        .max_count(1)
        .key_name(key_name)
        .network_interfaces(nic)
        .block_device_mappings(root_volume)
        .tag_specifications(instance_tags)
        .tag_specifications(volume_tags);
    // Off by default even on types that support it; without it the guest
    // has no `/dev/kvm` and the Android emulator can't start.
    if nested_virtualization {
        request = request.cpu_options(
            CpuOptionsRequest::builder()
                .nested_virtualization(NestedVirtualizationSpecification::Enabled)
                .build(),
        );
    }

    if terminate_on_shutdown {
        request = request.instance_initiated_shutdown_behavior(ShutdownBehavior::Terminate);
    }

    let output = request.send().await.map_err(|e| {
        classify_launch_error(
            e.code(),
            e.message(),
            format!("Could not launch EC2 instance: {e:?}"),
        )
    })?;

    output
        .instances()
        .first()
        .and_then(|i| i.instance_id())
        .map(|id| id.to_string())
        .ok_or_else(|| LaunchError::Other("RunInstances returned no instance id".to_string()))
}

/// Polls DescribeInstances until the instance is running and has a public IP,
/// or the time budget runs out.
pub async fn wait_for_running(
    ec2: &Client,
    instance_id: &str,
    budget: Duration,
) -> Result<String, String> {
    let deadline = Instant::now() + budget;
    loop {
        let output = ec2
            .describe_instances()
            .instance_ids(instance_id)
            .send()
            .await
            .map_err(|e| format!("Could not describe instance {instance_id}: {e:?}"))?;

        let instance = output
            .reservations()
            .first()
            .and_then(|r| r.instances().first());

        if let Some(instance) = instance {
            let state = instance.state().and_then(|s| s.name());
            if matches!(state, Some(InstanceStateName::Running)) {
                if let Some(ip) = instance.public_ip_address() {
                    return Ok(ip.to_string());
                }
            }
            if matches!(
                state,
                Some(InstanceStateName::Terminated) | Some(InstanceStateName::ShuttingDown)
            ) {
                return Err(format!(
                    "Instance {instance_id} entered unexpected state {:?} while waiting to run",
                    state
                ));
            }
        }

        if Instant::now() >= deadline {
            return Err(format!(
                "Timed out waiting for instance {instance_id} to reach running with a public IP"
            ));
        }
        tokio::time::sleep(Duration::from_secs(3)).await;
    }
}

/// Polls a TCP connection to `(host, port)` until it succeeds or the time
/// budget runs out — used as the readiness signal for the websockify port.
pub async fn wait_for_port_open(host: &str, port: u16, budget: Duration) -> Result<(), String> {
    let deadline = Instant::now() + budget;
    let addr = format!("{host}:{port}");
    loop {
        let socket_addrs: Vec<_> = addr
            .to_socket_addrs()
            .map_err(|e| format!("Could not resolve {addr}: {e}"))?
            .collect();

        for socket_addr in &socket_addrs {
            if tokio::time::timeout(Duration::from_secs(2), TcpStream::connect(socket_addr))
                .await
                .map(|r| r.is_ok())
                .unwrap_or(false)
            {
                return Ok(());
            }
        }

        if Instant::now() >= deadline {
            return Err(format!("Timed out waiting for {addr} to become reachable"));
        }
        tokio::time::sleep(Duration::from_secs(2)).await;
    }
}

/// Retrying readiness probe combining a TCP connect on port 22 with a real
/// SSH auth handshake using the rental's imported keypair — a TCP-open port
/// during early `sshd` startup can still reject auth for a few more seconds,
/// so the auth attempt itself (open + immediately close a session) is the
/// true readiness signal, not just the socket. This is what makes EC2's
/// inherent first-boot key injection into `~ubuntu/.ssh/authorized_keys`
/// (not something this app controls) observable as "done."
pub async fn wait_for_ssh_ready(
    host: &str,
    private_key_pem: &str,
    budget: Duration,
) -> Result<(), String> {
    let deadline = Instant::now() + budget;
    let mut last_err = String::new();
    loop {
        match crate::ssh::connect(host, "ubuntu", private_key_pem).await {
            Ok(handle) => {
                drop(handle);
                return Ok(());
            }
            Err(e) => last_err = e,
        }

        if Instant::now() >= deadline {
            return Err(format!(
                "Timed out waiting for SSH to become ready on {host}: {last_err}"
            ));
        }
        tokio::time::sleep(Duration::from_secs(3)).await;
    }
}

pub async fn terminate_instance(ec2: &Client, instance_id: &str) -> Result<(), String> {
    ec2.terminate_instances()
        .instance_ids(instance_id)
        .send()
        .await
        .map_err(|e| format!("Could not terminate instance {instance_id}: {e:?}"))?;
    Ok(())
}

pub async fn wait_for_terminated(
    ec2: &Client,
    instance_id: &str,
    budget: Duration,
) -> Result<(), String> {
    let deadline = Instant::now() + budget;
    loop {
        let output = ec2
            .describe_instances()
            .instance_ids(instance_id)
            .send()
            .await
            .map_err(|e| format!("Could not describe instance {instance_id}: {e:?}"))?;

        let state = output
            .reservations()
            .first()
            .and_then(|r| r.instances().first())
            .and_then(|i| i.state())
            .and_then(|s| s.name())
            .cloned();

        if matches!(state, Some(InstanceStateName::Terminated)) {
            return Ok(());
        }

        if Instant::now() >= deadline {
            return Err(format!(
                "Timed out waiting for instance {instance_id} to terminate"
            ));
        }
        tokio::time::sleep(Duration::from_secs(3)).await;
    }
}

pub enum Liveness {
    /// Running, with its current public IP.
    Running(String),
    /// Terminated, shutting down, stopped, or unknown to EC2 — nothing to
    /// reattach to.
    Gone,
}

/// One-shot DescribeInstances used when a restarted app reattaches to a
/// persisted rental. A transport/API error is returned as `Err` so the caller
/// can leave the rental untouched rather than wrongly releasing it.
pub async fn check_liveness(ec2: &Client, instance_id: &str) -> Result<Liveness, String> {
    let output = match ec2
        .describe_instances()
        .instance_ids(instance_id)
        .send()
        .await
    {
        Ok(o) => o,
        Err(e) => {
            // A terminated instance eventually ages out of DescribeInstances.
            if e.to_string().contains("InvalidInstanceID") {
                return Ok(Liveness::Gone);
            }
            return Err(format!("Could not describe instance {instance_id}: {e:?}"));
        }
    };
    let instance = output
        .reservations()
        .first()
        .and_then(|r| r.instances().first());
    match instance {
        Some(i)
            if matches!(
                i.state().and_then(|s| s.name()),
                Some(InstanceStateName::Running)
            ) =>
        {
            Ok(i.public_ip_address()
                .map(|ip| Liveness::Running(ip.to_string()))
                .unwrap_or(Liveness::Gone))
        }
        _ => Ok(Liveness::Gone),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const ZONE_REFUSAL: &str = "Your requested instance type (g6.xlarge) is not supported in \
        your requested Availability Zone (ap-south-1c). Please retry your request by not \
        specifying an Availability Zone or choosing ap-south-1a, ap-south-1b.";

    fn subnets(zones: &[&str]) -> Vec<LaunchSubnet> {
        zones
            .iter()
            .map(|z| LaunchSubnet {
                subnet_id: format!("subnet-{z}"),
                zone: z.to_string(),
            })
            .collect()
    }

    /// Launches across zones 1a, 1b, ... with one scripted outcome per zone.
    /// Returns the result and the zones that were tried.
    async fn run(outcomes: Vec<Result<String, LaunchError>>) -> (Result<String, String>, Vec<String>) {
        let zones = &["1a", "1b", "1c"][..outcomes.len()];
        let mut outcomes = outcomes.into_iter();
        let mut tried = Vec::new();
        let result = launch_in_first_working_zone(&subnets(zones), "g6.xlarge", "ap-south-1", |s| {
            tried.push(s.zone);
            std::future::ready(outcomes.next().unwrap())
        })
        .await;
        (result, tried)
    }

    #[test]
    fn classifies_launch_refusals() {
        let classify = |code, message| classify_launch_error(Some(code), Some(message), "raw".into());
        assert_eq!(classify("Unsupported", ZONE_REFUSAL), LaunchError::ZoneUnsupported);
        assert_eq!(classify("InsufficientInstanceCapacity", ""), LaunchError::NoCapacity);
        assert_eq!(
            classify("Unsupported", "The requested configuration is currently not supported."),
            LaunchError::Other("raw".into())
        );
        assert_eq!(classify("VcpuLimitExceeded", ""), LaunchError::Other("raw".into()));
        // A network failure has no AWS error code.
        assert_eq!(
            classify_launch_error(None, None, "raw".into()),
            LaunchError::Other("raw".into())
        );
    }

    #[tokio::test]
    async fn moves_past_zones_that_refuse_and_stops_at_the_first_success() {
        let (result, tried) = run(vec![
            Err(LaunchError::ZoneUnsupported),
            Ok("i-123".into()),
            Ok("i-456".into()),
        ])
        .await;
        assert_eq!(result.unwrap(), "i-123");
        assert_eq!(tried, ["1a", "1b"]);
    }

    #[tokio::test]
    async fn other_errors_stop_without_trying_another_zone() {
        let (result, tried) = run(vec![
            Err(LaunchError::Other("VcpuLimitExceeded".into())),
            Ok("i-456".into()),
        ])
        .await;
        assert_eq!(result.unwrap_err(), "VcpuLimitExceeded");
        assert_eq!(tried, ["1a"]);
    }

    #[tokio::test]
    async fn explains_when_no_zone_works() {
        let (unsupported, _) = run(vec![
            Err(LaunchError::ZoneUnsupported),
            Err(LaunchError::ZoneUnsupported),
        ])
        .await;
        assert_eq!(unsupported.unwrap_err(), explain_no_zone("g6.xlarge", "ap-south-1"));

        // Capacity can come back, so it wins over "not offered".
        let (full, _) = run(vec![
            Err(LaunchError::NoCapacity),
            Err(LaunchError::ZoneUnsupported),
        ])
        .await;
        let message = full.unwrap_err();
        assert!(message.contains("no free g6.xlarge machines right now in 1a."));
        assert!(message.contains("Try again later"));
    }

    #[test]
    fn legacy_standard_profile_maps_to_m5() {
        assert_eq!(instance_type_for("standard"), "m5.2xlarge");
        assert_eq!(instance_type_for("m8i-flex.xlarge"), "m8i-flex.xlarge");
    }
}

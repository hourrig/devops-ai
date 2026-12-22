use aws_sdk_ec2::types::{Filter, IpPermission, IpRange, Subnet};
use aws_sdk_ec2::Client;
use std::time::Duration;

pub const NOVNC_PORT: i32 = 6080;
pub const SSH_PORT: i32 = 22;

/// Looks up the current machine's public IP so the security group can be
/// scoped to it — never opened to 0.0.0.0/0.
pub async fn lookup_caller_ip() -> Result<String, String> {
    let body = reqwest::get("https://checkip.amazonaws.com")
        .await
        .map_err(|e| format!("Could not determine public IP: {e}"))?
        .text()
        .await
        .map_err(|e| format!("Could not read public IP response: {e}"))?;
    Ok(body.trim().to_string())
}

/// A subnet a rental can launch into. The subnet decides the availability zone.
#[derive(Clone, Debug, PartialEq)]
pub struct LaunchSubnet {
    pub subnet_id: String,
    pub zone: String,
}

/// One subnet per availability zone, in zone order. Within a zone, a subnet
/// that assigns public IPs is preferred, and zones that have one come first:
/// the app reaches the machine over the internet, and a subnet without that
/// setting is often private.
fn one_subnet_per_zone(subnets: &[Subnet]) -> Vec<LaunchSubnet> {
    let mut candidates: Vec<(bool, LaunchSubnet)> = subnets
        .iter()
        .filter_map(|s| {
            Some((
                s.map_public_ip_on_launch() != Some(true),
                LaunchSubnet {
                    subnet_id: s.subnet_id()?.to_string(),
                    zone: s.availability_zone()?.to_string(),
                },
            ))
        })
        .collect();
    candidates.sort_by(|(a_private, a), (b_private, b)| {
        a_private.cmp(b_private).then_with(|| a.zone.cmp(&b.zone))
    });

    let mut chosen: Vec<LaunchSubnet> = Vec::new();
    for (_, candidate) in candidates {
        if !chosen.iter().any(|c| c.zone == candidate.zone) {
            chosen.push(candidate);
        }
    }
    chosen
}

/// Keeps the subnets whose zone is in `offered_zones`. `None` means the zones
/// could not be looked up, so every subnet stays a candidate.
pub fn in_offered_zones(
    subnets: Vec<LaunchSubnet>,
    offered_zones: Option<&[String]>,
) -> Vec<LaunchSubnet> {
    match offered_zones {
        Some(zones) => subnets
            .into_iter()
            .filter(|s| zones.contains(&s.zone))
            .collect(),
        None => subnets,
    }
}

/// Finds the VPC to launch into and one subnet for each of its zones.
///
/// Prefers the account's default VPC, but falls back to any available VPC in
/// the region — some accounts (e.g. ones that never had a default VPC, or
/// had it deleted) have none, and this launch path shouldn't hard-fail just
/// because that one's missing.
pub async fn resolve_default_vpc_and_subnets(
    ec2: &Client,
) -> Result<(String, Vec<LaunchSubnet>), String> {
    let default_vpcs = ec2
        .describe_vpcs()
        .filters(Filter::builder().name("isDefault").values("true").build())
        .send()
        .await
        .map_err(|e| format!("Could not describe VPCs: {e:?}"))?;

    let vpc_id = match default_vpcs.vpcs().first().and_then(|v| v.vpc_id()) {
        Some(id) => id.to_string(),
        None => {
            let all_vpcs = ec2
                .describe_vpcs()
                .send()
                .await
                .map_err(|e| format!("Could not describe VPCs: {e:?}"))?;
            all_vpcs
                .vpcs()
                .first()
                .and_then(|v| v.vpc_id())
                .ok_or_else(|| {
                    "No VPCs found in this region/account — at least one VPC is needed to launch into"
                        .to_string()
                })?
                .to_string()
        }
    };

    let subnets = ec2
        .describe_subnets()
        .filters(
            Filter::builder()
                .name("vpc-id")
                .values(vpc_id.clone())
                .build(),
        )
        .send()
        .await
        .map_err(|e| format!("Could not describe subnets: {e:?}"))?;

    let subnets = one_subnet_per_zone(subnets.subnets());
    if subnets.is_empty() {
        return Err(format!("No subnets found in VPC {vpc_id}"));
    }

    Ok((vpc_id, subnets))
}

/// Authorizes a single TCP port, scoped to the caller's own `/32` — never
/// widen any of these to 0.0.0.0/0.
async fn authorize_port(
    ec2: &Client,
    group_id: &str,
    port: i32,
    caller_ip: &str,
) -> Result<(), String> {
    let cidr = format!("{caller_ip}/32");
    ec2.authorize_security_group_ingress()
        .group_id(group_id)
        .ip_permissions(
            IpPermission::builder()
                .ip_protocol("tcp")
                .from_port(port)
                .to_port(port)
                .ip_ranges(IpRange::builder().cidr_ip(cidr).build())
                .build(),
        )
        .send()
        .await
        .map_err(|e| format!("Could not authorize security group ingress on port {port}: {e:?}"))?;
    Ok(())
}

/// The ports a rental's security group opens to the caller. GPU rentals reach
/// the desktop and vLLM through an SSH tunnel, so for them only SSH is open.
pub fn ingress_ports(tunneled: bool) -> Vec<i32> {
    if tunneled {
        vec![SSH_PORT]
    } else {
        vec![NOVNC_PORT, SSH_PORT]
    }
}

/// Creates a security group opening `ports` (see [`ingress_ports`]), each
/// scoped ONLY to the caller's current IP. SSH is opened deliberately, so
/// this app's own Ansible provisioning (and the on-demand terminal) can
/// reach the instance — never widen any rule to 0.0.0.0/0.
pub async fn create_scoped_security_group(
    ec2: &Client,
    vpc_id: &str,
    rental_id: &str,
    caller_ip: &str,
    ports: &[i32],
) -> Result<String, String> {
    let created = ec2
        .create_security_group()
        .group_name(format!("rdm-{rental_id}"))
        .description("Remote Dev Machine rental - noVNC and SSH access scoped to one caller IP")
        .vpc_id(vpc_id)
        .send()
        .await
        .map_err(|e| format!("Could not create security group: {e:?}"))?;

    let group_id = created
        .group_id()
        .ok_or_else(|| "CreateSecurityGroup returned no group id".to_string())?
        .to_string();

    for port in ports {
        authorize_port(ec2, &group_id, *port, caller_ip).await?;
    }

    Ok(group_id)
}

/// Security group deletion fails while it's still attached to a terminating
/// ENI, so retry with backoff instead of treating the first failure as final.
pub async fn delete_security_group(ec2: &Client, group_id: &str) -> Result<(), String> {
    let mut last_err = String::new();
    for attempt in 0..8 {
        match ec2.delete_security_group().group_id(group_id).send().await {
            Ok(_) => return Ok(()),
            Err(e) => {
                last_err = e.to_string();
                tokio::time::sleep(Duration::from_secs(3 + attempt)).await;
            }
        }
    }
    Err(format!(
        "Could not delete security group {group_id} after retries: {last_err}"
    ))
}

/// Re-scopes the group's SSH and noVNC rules to `caller_ip` — the group is
/// created with the caller's IP at rental start, so a changed IP (new
/// network, VPN) would otherwise lock the user out of a running rental.
/// Existing rules for those two ports are revoked first; the rules stay
/// scoped to a single `/32`. A no-op when already scoped to `caller_ip`. Only
/// ports the group already opens are re-scoped, so a tunneled (SSH-only)
/// group never grows a noVNC rule.
pub async fn rescope_security_group(
    ec2: &Client,
    group_id: &str,
    caller_ip: &str,
) -> Result<(), String> {
    let wanted = format!("{caller_ip}/32");
    let described = ec2
        .describe_security_groups()
        .group_ids(group_id)
        .send()
        .await
        .map_err(|e| format!("Could not describe security group {group_id}: {e:?}"))?;

    let mut stale = Vec::new();
    let mut current_ports = Vec::new();
    let mut open_ports = Vec::new();
    for group in described.security_groups() {
        for perm in group.ip_permissions() {
            let Some(port) = perm.from_port() else {
                continue;
            };
            if port != NOVNC_PORT && port != SSH_PORT {
                continue;
            }
            open_ports.push(port);
            let cidrs: Vec<&str> = perm
                .ip_ranges()
                .iter()
                .filter_map(|r| r.cidr_ip())
                .collect();
            if cidrs == [wanted.as_str()] {
                current_ports.push(port);
            } else {
                stale.push(perm.clone());
            }
        }
    }

    if !stale.is_empty() {
        ec2.revoke_security_group_ingress()
            .group_id(group_id)
            .set_ip_permissions(Some(stale))
            .send()
            .await
            .map_err(|e| format!("Could not revoke stale ingress rules: {e:?}"))?;
    }
    open_ports.sort_unstable();
    open_ports.dedup();
    for port in open_ports {
        if !current_ports.contains(&port) {
            authorize_port(ec2, group_id, port, caller_ip).await?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn subnet(id: &str, zone: &str, public: bool) -> Subnet {
        Subnet::builder()
            .subnet_id(id)
            .availability_zone(zone)
            .map_public_ip_on_launch(public)
            .build()
    }

    fn ids(subnets: &[LaunchSubnet]) -> Vec<&str> {
        subnets.iter().map(|s| s.subnet_id.as_str()).collect()
    }

    #[test]
    fn picks_one_subnet_per_zone_preferring_public_ones() {
        let subnets = one_subnet_per_zone(&[
            subnet("c-public", "ap-south-1c", true),
            subnet("a-private", "ap-south-1a", false),
            subnet("b-private", "ap-south-1b", false),
            subnet("b-public", "ap-south-1b", true),
        ]);
        assert_eq!(ids(&subnets), ["b-public", "c-public", "a-private"]);
    }

    #[test]
    fn skips_zones_that_do_not_offer_the_type() {
        // The reported failure: g6.xlarge is offered in 1a and 1b, but the
        // first subnet AWS listed was in 1c.
        let subnets = one_subnet_per_zone(&[
            subnet("c", "ap-south-1c", true),
            subnet("a", "ap-south-1a", true),
            subnet("b", "ap-south-1b", true),
        ]);
        let offered = ["ap-south-1a".to_string(), "ap-south-1b".to_string()];
        assert_eq!(ids(&in_offered_zones(subnets.clone(), Some(&offered))), ["a", "b"]);
        assert!(in_offered_zones(subnets.clone(), Some(&[])).is_empty());
        // Zones unknown: keep every subnet.
        assert_eq!(ids(&in_offered_zones(subnets, None)), ["a", "b", "c"]);
    }

    #[test]
    fn tunneled_groups_open_only_ssh() {
        assert_eq!(ingress_ports(true), vec![SSH_PORT]);
        assert_eq!(ingress_ports(false), vec![NOVNC_PORT, SSH_PORT]);
    }
}

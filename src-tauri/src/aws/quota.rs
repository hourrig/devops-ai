//! GPU instances need vCPU quota that new AWS accounts don't have: the default
//! for "Running On-Demand G and VT instances" is 0, so the first launch fails
//! until the user asks AWS for an increase. Check up front and say so plainly.

use aws_sdk_servicequotas::Client as QuotaClient;

/// "Running On-Demand G and VT instances", in vCPUs.
const G_AND_VT_QUOTA_CODE: &str = "L-DB2E81BA";

/// Where to request an increase for this quota.
pub fn increase_url(region: &str) -> String {
    format!(
        "https://{region}.console.aws.amazon.com/servicequotas/home/services/ec2/quotas/{G_AND_VT_QUOTA_CODE}"
    )
}

/// The message shown when an account can't run `needed_vcpus` of G instances.
pub fn explain_shortfall(quota_vcpus: Option<f64>, needed_vcpus: i32, region: &str) -> String {
    let have = match quota_vcpus {
        Some(q) => format!(
            "Your account's limit for \"Running On-Demand G and VT instances\" in {region} is {q:.0} vCPUs"
        ),
        None => format!(
            "Your account has no quota for \"Running On-Demand G and VT instances\" in {region}"
        ),
    };
    format!(
        "{have}, and this machine needs {needed_vcpus}. AWS gives new accounts 0 by default, so \
         request an increase first: {}. Increases are usually approved within a day, and nothing \
         was launched or billed.",
        increase_url(region)
    )
}

/// Whether the quota covers the machine.
pub fn covers(quota_vcpus: f64, needed_vcpus: i32) -> bool {
    quota_vcpus >= f64::from(needed_vcpus)
}

/// Whether a launch error text is AWS refusing for vCPU quota.
pub fn is_quota_error(error: &str) -> bool {
    error.contains("VcpuLimitExceeded") || error.contains("InstanceLimitExceeded")
}

/// Reads the account's G/VT vCPU quota. `Ok(None)` means it could not be read
/// (no `servicequotas:GetServiceQuota` permission, or the API refused), so the
/// caller falls back to handling the launch error.
pub async fn read_g_vcpu_quota(sdk_config: &aws_config::SdkConfig) -> Option<f64> {
    let client = QuotaClient::new(sdk_config);
    let output = client
        .get_service_quota()
        .service_code("ec2")
        .quota_code(G_AND_VT_QUOTA_CODE)
        .send()
        .await
        .map_err(|e| eprintln!("quota: could not read the G/VT vCPU quota: {e:?}"))
        .ok()?;
    output.quota().and_then(|q| q.value())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn zero_quota_does_not_cover_any_gpu_machine() {
        assert!(!covers(0.0, 4));
        assert!(covers(4.0, 4));
        assert!(covers(8.0, 4));
    }

    #[test]
    fn shortfall_message_explains_the_default_and_links_the_request_page() {
        let message = explain_shortfall(Some(0.0), 4, "us-east-1");
        assert!(message.contains("0 vCPUs"));
        assert!(message.contains("needs 4"));
        assert!(message.contains("us-east-1.console.aws.amazon.com/servicequotas"));
        assert!(message.contains("L-DB2E81BA"));
        assert!(message.contains("nothing was launched"));
    }

    #[test]
    fn recognises_quota_launch_errors() {
        assert!(is_quota_error("Could not launch EC2 instance: VcpuLimitExceeded"));
        assert!(!is_quota_error("Could not launch EC2 instance: InsufficientInstanceCapacity"));
    }
}

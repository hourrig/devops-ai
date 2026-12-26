use aws_sdk_ec2::types::{
    ArchitectureType, Filter, InstanceType, InstanceTypeInfo, LocationType,
    SupportedAdditionalProcessorFeature,
};
use aws_sdk_ec2::Client;
use futures::stream::{self, StreamExt};
use serde::Serialize;

use super::instance::{GPU_DEFAULT_VOLUME_GB, ROOT_VOLUME_GB};
use super::pricing;

/// Smallest machine worth offering: the VNC desktop, an IDE and an Android
/// emulator together don't fit in less.
const MIN_VCPUS: i32 = 4;
const MIN_MEMORY_MIB: i64 = 8 * 1024;
/// Concurrent Price List API calls while pricing the list. The API's rate
/// limit is low: 8 at once got most calls throttled.
const PRICING_CONCURRENCY: usize = 2;

/// One selectable instance type, as shown in the machine picker.
#[derive(Clone, Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct InstanceTypeOption {
    pub instance_type: String,
    pub vcpus: i32,
    pub memory_gib: f64,
    /// All-in hourly rate (instance + root volume + public IPv4), or `None`
    /// when neither the Price List API nor the built-in table knows it.
    pub hourly_usd: Option<f64>,
    pub price_source: Option<String>,
    /// Set for GPU machines, which run vLLM instead of the Android emulator.
    pub gpu: Option<GpuOption>,
    /// Cost of one GB of root disk per hour, so the UI can price a disk size
    /// the user changes without another round trip.
    pub ebs_usd_per_gb_hour: f64,
}

/// The single GPU of a GPU machine.
#[derive(Clone, Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct GpuOption {
    pub name: String,
    pub vram_gib: f64,
    /// Root disk size the listed price assumes.
    pub default_volume_gb: i32,
}

/// Whether this type can run the Android emulator: x86_64 (the emulator's
/// Linux host builds are x86_64-only), nested virtualization so `/dev/kvm`
/// exists inside the VM, not bare metal (KVM-capable too, but several $/hr),
/// and big enough for desktop + IDE + emulator.
pub fn is_capable(info: &InstanceTypeInfo) -> bool {
    let Some(cpu) = info.processor_info() else {
        return false;
    };
    let x86 = cpu
        .supported_architectures()
        .contains(&ArchitectureType::X8664);
    let nested = cpu
        .supported_features()
        .contains(&SupportedAdditionalProcessorFeature::NestedVirtualization);
    let vcpus = info.v_cpu_info().and_then(|v| v.default_v_cpus()).unwrap_or(0);
    let memory = info.memory_info().and_then(|m| m.size_in_mib()).unwrap_or(0);
    x86 && nested
        && info.bare_metal() != Some(true)
        && vcpus >= MIN_VCPUS
        && memory >= MIN_MEMORY_MIB
}

/// Whether this is a single-GPU G5 or G6 size. Those two families are the
/// ones the GPU flow supports: NVIDIA A10G and L4, both fine for vLLM, and
/// both on the Deep Learning AMI. The desktop still renders on the CPU.
pub fn is_gpu_capable(info: &InstanceTypeInfo) -> bool {
    let Some(name) = info.instance_type().map(|t| t.as_str()) else {
        return false;
    };
    let supported_family = name.starts_with("g5.") || name.starts_with("g6.");
    let Some(cpu) = info.processor_info() else {
        return false;
    };
    let x86 = cpu
        .supported_architectures()
        .contains(&ArchitectureType::X8664);
    let gpu_count: i32 = info
        .gpu_info()
        .map(|g| g.gpus().iter().map(|d| d.count().unwrap_or(0)).sum())
        .unwrap_or(0);
    let vcpus = info.v_cpu_info().and_then(|v| v.default_v_cpus()).unwrap_or(0);
    supported_family && x86 && gpu_count == 1 && info.bare_metal() != Some(true) && vcpus >= MIN_VCPUS
}

fn gpu_option(info: &InstanceTypeInfo) -> Option<GpuOption> {
    let device = info.gpu_info()?.gpus().first()?;
    let vram_mib = device
        .memory_info()
        .and_then(|m| m.size_in_mib())
        .or_else(|| info.gpu_info().and_then(|g| g.total_gpu_memory_in_mib()))? as f64;
    Some(GpuOption {
        name: device.name().unwrap_or("NVIDIA GPU").to_string(),
        vram_gib: vram_mib / 1024.0,
        default_volume_gb: GPU_DEFAULT_VOLUME_GB,
    })
}

fn to_option(info: &InstanceTypeInfo) -> Option<InstanceTypeOption> {
    Some(InstanceTypeOption {
        instance_type: info.instance_type()?.as_str().to_string(),
        vcpus: info.v_cpu_info()?.default_v_cpus()?,
        memory_gib: info.memory_info()?.size_in_mib()? as f64 / 1024.0,
        hourly_usd: None,
        price_source: None,
        gpu: if is_gpu_capable(info) { gpu_option(info) } else { None },
        ebs_usd_per_gb_hour: pricing::ebs_hourly(1),
    })
}

/// Cheapest first; unpriced types go last, then by size.
pub fn sort_options(options: &mut [InstanceTypeOption]) {
    options.sort_by(|a, b| {
        let price = |o: &InstanceTypeOption| o.hourly_usd.unwrap_or(f64::INFINITY);
        price(a)
            .total_cmp(&price(b))
            .then(a.vcpus.cmp(&b.vcpus))
            .then(a.memory_gib.total_cmp(&b.memory_gib))
            .then(a.instance_type.cmp(&b.instance_type))
    });
}

/// Every instance type in the client's region that can run the Android
/// emulator, plus the single-GPU G5/G6 sizes, priced and sorted cheapest
/// first (GPU machines sort after the CPU ones in the UI).
pub async fn list_emulator_capable(
    ec2: &Client,
    sdk_config: &aws_config::SdkConfig,
    region: &str,
) -> Result<Vec<InstanceTypeOption>, String> {
    let mut pages = ec2
        .describe_instance_types()
        .filters(
            Filter::builder()
                .name("processor-info.supported-architecture")
                .values("x86_64")
                .build(),
        )
        .filters(
            Filter::builder()
                .name("current-generation")
                .values("true")
                .build(),
        )
        .into_paginator()
        .send();

    let mut options = Vec::new();
    while let Some(page) = pages.next().await {
        let page = page.map_err(|e| format!("Could not list instance types: {e:?}"))?;
        options.extend(
            page.instance_types()
                .iter()
                .filter(|i| is_capable(i) || is_gpu_capable(i))
                .filter_map(to_option),
        );
    }

    let mut priced: Vec<InstanceTypeOption> = stream::iter(options)
        .map(|mut option| async move {
            let volume_gb = option
                .gpu
                .as_ref()
                .map_or(ROOT_VOLUME_GB, |g| g.default_volume_gb);
            if let Ok(rate) =
                pricing::hourly_rate(sdk_config, region, &option.instance_type, volume_gb).await
            {
                option.hourly_usd = Some(rate.total());
                option.price_source = Some(rate.source.as_str().to_string());
            }
            option
        })
        .buffer_unordered(PRICING_CONCURRENCY)
        .collect()
        .await;

    sort_options(&mut priced);
    Ok(priced)
}

/// Re-checks a single type at launch time, so a stale or hand-edited
/// selection fails up front instead of launching a VM with no `/dev/kvm`.
pub async fn is_emulator_capable(ec2: &Client, instance_type: &str) -> Result<bool, String> {
    let output = ec2
        .describe_instance_types()
        .instance_types(InstanceType::from(instance_type))
        .send()
        .await
        .map_err(|e| format!("Could not look up instance type {instance_type}: {e:?}"))?;
    Ok(output.instance_types().first().is_some_and(is_capable))
}

/// Re-checks a GPU type at launch time and returns its vCPU count, which the
/// quota check needs. Errors when the type isn't a supported single-GPU size.
pub async fn gpu_vcpus(ec2: &Client, instance_type: &str) -> Result<i32, String> {
    let output = ec2
        .describe_instance_types()
        .instance_types(InstanceType::from(instance_type))
        .send()
        .await
        .map_err(|e| format!("Could not look up instance type {instance_type}: {e:?}"))?;
    let info = output
        .instance_types()
        .first()
        .filter(|i| is_gpu_capable(i))
        .ok_or_else(|| {
            format!("Instance type {instance_type} is not a supported single-GPU G5/G6 size")
        })?;
    Ok(info.v_cpu_info().and_then(|v| v.default_v_cpus()).unwrap_or(0))
}

/// The availability zones of the client's region that offer this type. AWS
/// doesn't stock every type in every zone, so launching into an arbitrary
/// subnet can be refused.
pub async fn zones_offering(ec2: &Client, instance_type: &str) -> Result<Vec<String>, String> {
    let mut pages = ec2
        .describe_instance_type_offerings()
        .location_type(LocationType::AvailabilityZone)
        .filters(
            Filter::builder()
                .name("instance-type")
                .values(instance_type)
                .build(),
        )
        .into_paginator()
        .send();

    let mut zones = Vec::new();
    while let Some(page) = pages.next().await {
        let page =
            page.map_err(|e| format!("Could not look up zones for {instance_type}: {e:?}"))?;
        zones.extend(
            page.instance_type_offerings()
                .iter()
                .filter_map(|o| o.location())
                .map(str::to_string),
        );
    }
    zones.sort_unstable();
    Ok(zones)
}

#[cfg(test)]
mod tests {
    use super::*;
    use aws_sdk_ec2::types::{
        GpuDeviceInfo, GpuDeviceMemoryInfo, GpuInfo, MemoryInfo, ProcessorInfo, VCpuInfo,
    };

    fn gpu_info(name: &str, gpus: i32, vcpus: i32) -> InstanceTypeInfo {
        InstanceTypeInfo::builder()
            .instance_type(InstanceType::from(name))
            .processor_info(
                ProcessorInfo::builder()
                    .supported_architectures(ArchitectureType::X8664)
                    .build(),
            )
            .bare_metal(false)
            .v_cpu_info(VCpuInfo::builder().default_v_cpus(vcpus).build())
            .memory_info(MemoryInfo::builder().size_in_mib(16384).build())
            .gpu_info(
                GpuInfo::builder()
                    .gpus(
                        GpuDeviceInfo::builder()
                            .name("A10G")
                            .count(gpus)
                            .memory_info(GpuDeviceMemoryInfo::builder().size_in_mib(24576).build())
                            .build(),
                    )
                    .build(),
            )
            .build()
    }

    #[test]
    fn accepts_single_gpu_g5_and_g6_sizes() {
        let g5 = gpu_info("g5.xlarge", 1, 4);
        assert!(is_gpu_capable(&g5));
        let option = to_option(&g5).unwrap();
        let gpu = option.gpu.unwrap();
        assert_eq!(gpu.name, "A10G");
        assert_eq!(gpu.vram_gib, 24.0);
        assert!(is_gpu_capable(&gpu_info("g6.2xlarge", 1, 8)));
    }

    #[test]
    fn rejects_multi_gpu_other_families_and_tiny_sizes() {
        assert!(!is_gpu_capable(&gpu_info("g5.12xlarge", 4, 48)));
        assert!(!is_gpu_capable(&gpu_info("p3.2xlarge", 1, 8)));
        assert!(!is_gpu_capable(&gpu_info("g5.large", 1, 2)));
        // A non-GPU type is not a GPU machine.
        assert!(!is_gpu_capable(&info("m5.2xlarge", ArchitectureType::X8664, false, false, 8, 32768)));
        // And a plain CPU option carries no GPU details.
        let cpu = info("m8i-flex.xlarge", ArchitectureType::X8664, true, false, 4, 16384);
        assert!(to_option(&cpu).unwrap().gpu.is_none());
    }

    fn info(
        name: &str,
        arch: ArchitectureType,
        nested: bool,
        bare_metal: bool,
        vcpus: i32,
        mib: i64,
    ) -> InstanceTypeInfo {
        let mut cpu = ProcessorInfo::builder().supported_architectures(arch);
        if nested {
            cpu = cpu.supported_features(SupportedAdditionalProcessorFeature::NestedVirtualization);
        }
        InstanceTypeInfo::builder()
            .instance_type(InstanceType::from(name))
            .processor_info(cpu.build())
            .bare_metal(bare_metal)
            .v_cpu_info(VCpuInfo::builder().default_v_cpus(vcpus).build())
            .memory_info(MemoryInfo::builder().size_in_mib(mib).build())
            .build()
    }

    #[test]
    fn accepts_nested_virt_x86_of_minimum_size() {
        let i = info("m8i-flex.xlarge", ArchitectureType::X8664, true, false, 4, 16384);
        assert!(is_capable(&i));
        let option = to_option(&i).unwrap();
        assert_eq!(option.instance_type, "m8i-flex.xlarge");
        assert_eq!(option.memory_gib, 16.0);
    }

    #[test]
    fn rejects_without_nested_virtualization() {
        assert!(!is_capable(&info("m5.2xlarge", ArchitectureType::X8664, false, false, 8, 32768)));
    }

    #[test]
    fn rejects_bare_metal_arm_and_too_small() {
        assert!(!is_capable(&info("m8i.metal-48xl", ArchitectureType::X8664, true, true, 192, 786432)));
        assert!(!is_capable(&info("m8g.xlarge", ArchitectureType::Arm64, true, false, 4, 16384)));
        assert!(!is_capable(&info("c8i.large", ArchitectureType::X8664, true, false, 2, 4096)));
        assert!(!is_capable(&info("c8i-flex.xlarge", ArchitectureType::X8664, true, false, 4, 4096)));
    }

    #[test]
    fn sorts_cheapest_first_with_unpriced_last() {
        let opt = |t: &str, price: Option<f64>, vcpus: i32| InstanceTypeOption {
            instance_type: t.into(),
            vcpus,
            memory_gib: 16.0,
            hourly_usd: price,
            price_source: None,
            gpu: None,
            ebs_usd_per_gb_hour: 0.0,
        };
        let mut options = vec![
            opt("unpriced", None, 4),
            opt("pricey", Some(0.5), 8),
            opt("cheap", Some(0.2), 4),
        ];
        sort_options(&mut options);
        let names: Vec<_> = options.iter().map(|o| o.instance_type.as_str()).collect();
        assert_eq!(names, ["cheap", "pricey", "unpriced"]);
    }
}

# Optional cloud GPU overflow (disabled by default). L4 VMs join the office k3s cluster as
# labelled/tainted agents over an outbound WireGuard tunnel to the office hub, so the cluster
# still has zero inbound ports. vision-worker shards scale onto them when the office GPU
# saturates (GPUSaturated alert) or during GPU node failure (docs/runbooks/gpu-node-failure.md).
# Join secrets (k3s token, WireGuard private key) are read at boot from per-instance metadata
# that the operator sets out-of-band at scale-up, so nothing secret lives in Terraform state.
locals {
  overflow = var.gpu_overflow.enabled ? { pool = var.gpu_overflow } : {}
}

resource "google_compute_network" "overflow" {
  for_each                = local.overflow
  name                    = "watchman-${var.env}-gpu-overflow"
  auto_create_subnetworks = false
}

resource "google_compute_subnetwork" "overflow" {
  for_each                 = local.overflow
  name                     = "watchman-${var.env}-gpu-overflow"
  network                  = google_compute_network.overflow[each.key].id
  region                   = var.region
  ip_cidr_range            = "10.250.0.0/24"
  private_ip_google_access = true
}

resource "google_compute_router" "overflow" {
  for_each = local.overflow
  name     = "watchman-${var.env}-gpu-overflow"
  network  = google_compute_network.overflow[each.key].id
  region   = var.region
}

resource "google_compute_router_nat" "overflow" {
  for_each                           = local.overflow
  name                               = "watchman-${var.env}-gpu-overflow"
  router                             = google_compute_router.overflow[each.key].name
  region                             = var.region
  nat_ip_allocate_option             = "AUTO_ONLY"
  source_subnetwork_ip_ranges_to_nat = "ALL_SUBNETWORKS_ALL_IP_RANGES"
}

# No inbound except IAP SSH for break-glass.
resource "google_compute_firewall" "iap_ssh" {
  for_each      = local.overflow
  name          = "watchman-${var.env}-iap-ssh"
  network       = google_compute_network.overflow[each.key].id
  direction     = "INGRESS"
  source_ranges = ["35.235.240.0/20"]
  allow {
    protocol = "tcp"
    ports    = ["22"]
  }
}

resource "google_service_account" "overflow" {
  for_each     = local.overflow
  account_id   = "gpu-overflow-node"
  display_name = "GPU overflow k3s agent (${var.env})"
}

resource "google_compute_instance_template" "overflow" {
  for_each     = local.overflow
  name_prefix  = "watchman-${var.env}-gpu-"
  machine_type = each.value.machine_type
  region       = var.region
  labels       = local.labels
  tags         = ["watchman-gpu-overflow"]

  disk {
    source_image = "projects/ubuntu-os-accelerator-images/global/images/family/ubuntu-accelerator-2204-amd64-with-nvidia-550"
    disk_size_gb = 200
    disk_type    = "pd-balanced"
    boot         = true
    auto_delete  = true
  }
  network_interface {
    subnetwork = google_compute_subnetwork.overflow[each.key].id
  }
  scheduling {
    on_host_maintenance = "TERMINATE"
    automatic_restart   = true
  }
  shielded_instance_config {
    enable_secure_boot          = false # NVIDIA driver modules are not signed for Secure Boot in this image
    enable_vtpm                 = true
    enable_integrity_monitoring = true
  }
  service_account {
    email  = google_service_account.overflow[each.key].email
    scopes = ["https://www.googleapis.com/auth/logging.write", "https://www.googleapis.com/auth/monitoring.write"]
  }
  metadata = {
    enable-oslogin = "TRUE"
    startup-script = templatefile("${path.module}/templates/gpu-node-startup.sh.tftpl", {
      office_wg_endpoint = each.value.office_wg_endpoint
      k3s_server_url     = each.value.k3s_server_url
    })
  }
  lifecycle {
    create_before_destroy = true
  }
}

resource "google_compute_region_instance_group_manager" "overflow" {
  for_each           = local.overflow
  name               = "watchman-${var.env}-gpu-overflow"
  region             = var.region
  base_instance_name = "wm-gpu"
  target_size        = each.value.size
  version {
    instance_template = google_compute_instance_template.overflow[each.key].id
  }
  update_policy {
    type                  = "PROACTIVE"
    minimal_action        = "REPLACE"
    max_unavailable_fixed = 3
    max_surge_fixed       = 0
  }
}

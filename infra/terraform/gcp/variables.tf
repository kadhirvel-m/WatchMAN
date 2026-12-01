variable "project_id" {
  description = "GCP project for WatchMAN (one per environment, e.g. watchman-prod)."
  type        = string
}

variable "region" {
  description = "Region for every resource. India data residency (DPDP): asia-south1 only."
  type        = string
  default     = "asia-south1"
  validation {
    condition     = contains(["asia-south1", "asia-south2"], var.region)
    error_message = "Only Indian regions (asia-south1 Mumbai, asia-south2 Delhi) are allowed."
  }
}

variable "env" {
  description = "staging or prod."
  type        = string
  validation {
    condition     = contains(["staging", "prod"], var.env)
    error_message = "env must be staging or prod."
  }
}

variable "github_repository" {
  description = "owner/repo allowed to impersonate the CI service account via OIDC."
  type        = string
  default     = "watchman-ai/watchman"
}

variable "enforce_location_policy" {
  description = "Apply the gcp.resourceLocations org policy on the project (needs orgpolicy.policyAdmin)."
  type        = bool
  default     = true
}

variable "wal_retention_days" {
  description = "Days of WAL-G backups kept in GCS. Must exceed WALG_RETAIN_FULL (14 nightly base backups)."
  type        = number
  default     = 35
  validation {
    condition     = var.wal_retention_days >= 15
    error_message = "Keep at least 15 days of WAL so the oldest base backup stays restorable."
  }
}

variable "gpu_overflow" {
  description = <<-EOT
    Optional cloud GPU overflow pool (docs/enterprise/operations.md "capacity"): L4 VMs in
    asia-south1 that join the office k3s cluster as agents over WireGuard and run extra
    vision-worker shards. Disabled by default; set enabled=true and size>0 to use.
  EOT
  type = object({
    enabled            = bool
    size               = number
    machine_type       = string
    office_wg_endpoint = string
    k3s_server_url     = string
  })
  default = {
    enabled            = false
    size               = 0
    machine_type       = "g2-standard-8" # 1x NVIDIA L4 24 GB
    office_wg_endpoint = ""
    k3s_server_url     = ""
  }
  validation {
    condition     = var.gpu_overflow.size >= 0 && var.gpu_overflow.size <= 8
    error_message = "gpu_overflow.size must be between 0 and 8."
  }
}

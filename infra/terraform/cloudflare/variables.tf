variable "account_id" {
  description = "Cloudflare account ID."
  type        = string
  validation {
    condition     = can(regex("^[0-9a-f]{32}$", var.account_id))
    error_message = "account_id must be a 32-char hex Cloudflare account ID."
  }
}

variable "zone_name" {
  description = "Apex domain, e.g. watchman.example.in."
  type        = string
}

variable "env" {
  description = "Environment: staging or prod. Staging hostnames get a `staging.` prefix."
  type        = string
  validation {
    condition     = contains(["staging", "prod"], var.env)
    error_message = "env must be staging or prod."
  }
}

variable "admin_emails" {
  description = "WatchMAN staff allowed through Cloudflare Access to admin hosts (Grafana, Argo CD, Supabase Studio)."
  type        = list(string)
  validation {
    condition     = length(var.admin_emails) > 0 && alltrue([for e in var.admin_emails : can(regex("^[^@]+@[^@]+$", e))])
    error_message = "admin_emails must be a non-empty list of email addresses."
  }
}

variable "office_egress_ips" {
  description = "Office static WAN IPs (both ISPs). Admin Access policy additionally requires one of these OR WARP-enrolled device."
  type        = list(string)
  default     = []
}

variable "api_rate_limit_per_minute" {
  description = "Per-IP request budget for api.<domain>/api/* before blocking (CGNAT-aware: generous)."
  type        = number
  default     = 1200
}

variable "login_rate_limit_per_minute" {
  description = "Per-IP budget for auth token/login endpoints (P07 brute force)."
  type        = number
  default     = 20
}

variable "webhook_rate_limit_per_minute" {
  description = "Per-colo budget for the WhatsApp webhook (Meta delivers in bursts)."
  type        = number
  default     = 3000
}

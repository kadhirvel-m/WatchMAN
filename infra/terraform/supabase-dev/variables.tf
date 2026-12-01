variable "organization_id" {
  description = "Supabase organization slug/ID that owns the dev project."
  type        = string
}

variable "project_name" {
  description = "Supabase Cloud project for shared development (ADR-0004: cloud for dev, self-hosted for prod)."
  type        = string
  default     = "watchman-dev"
}

variable "region" {
  description = "Supabase region. ap-south-1 (Mumbai) keeps dev data in India."
  type        = string
  default     = "ap-south-1"
  validation {
    condition     = var.region == "ap-south-1"
    error_message = "Dev data must stay in India: use ap-south-1."
  }
}

variable "site_url" {
  description = "Web app URL used in auth emails."
  type        = string
  default     = "http://localhost:3000"
}

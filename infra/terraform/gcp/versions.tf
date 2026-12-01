terraform {
  required_version = ">= 1.6.0, < 2.0.0"
  required_providers {
    google = { source = "hashicorp/google", version = "~> 6.12" }
  }
  backend "gcs" {
    bucket = "watchman-tfstate"
    prefix = "gcp"
  }
}

# Credentials: GitHub Actions via Workload Identity Federation (no keys), or `gcloud auth
# application-default login` for an admin. Everything lives in asia-south1 (Mumbai): data stays in India.
provider "google" {
  project = var.project_id
  region  = var.region
}

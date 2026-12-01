output "ai_brain_service_account" {
  description = "Create a key (or use WIF) and seal it into wm-ai-brain-env GOOGLE_APPLICATION_CREDENTIALS_JSON."
  value       = google_service_account.ai_brain.email
}

output "walg_service_account" {
  value = google_service_account.walg.email
}

output "velero_service_account" {
  value = google_service_account.velero.email
}

output "wal_bucket" {
  value = google_storage_bucket.wal.url
}

output "velero_bucket" {
  value = google_storage_bucket.velero.name
}

output "github_wif_provider" {
  description = "Use as workload_identity_provider in google-github-actions/auth."
  value       = google_iam_workload_identity_pool_provider.github.name
}

output "terraform_ci_service_account" {
  value = google_service_account.terraform_ci.email
}

# ------------------------------------------------------------------ Vertex AI (ai-brain)
# Least privilege: a custom role with only the prediction permission Gemini generateContent /
# embeddings need. No model management, no dataset access, no other regions are configured.
resource "google_project_iam_custom_role" "vertex_invoker" {
  role_id     = "watchmanVertexInvoker"
  title       = "WatchMAN Vertex AI invoker"
  description = "Call Gemini / embedding publisher models only (ai-brain router)."
  permissions = ["aiplatform.endpoints.predict"]
}

resource "google_service_account" "ai_brain" {
  account_id   = "ai-brain-vertex"
  display_name = "WatchMAN ai-brain -> Vertex AI (${var.env})"
}

resource "google_project_iam_member" "ai_brain_vertex" {
  project = var.project_id
  role    = google_project_iam_custom_role.vertex_invoker.id
  member  = "serviceAccount:${google_service_account.ai_brain.email}"
}

# ------------------------------------------------------------------ backup writers
resource "google_service_account" "walg" {
  account_id   = "walg-writer"
  display_name = "WAL-G Postgres archiver (${var.env})"
}

resource "google_service_account" "velero" {
  account_id   = "velero"
  display_name = "Velero cluster backups (${var.env})"
}

# WAL-G: write + read + list, no delete of recent objects (bucket retention policy blocks it).
resource "google_storage_bucket_iam_member" "walg" {
  bucket = google_storage_bucket.wal.name
  role   = "roles/storage.objectAdmin"
  member = "serviceAccount:${google_service_account.walg.email}"
}

resource "google_storage_bucket_iam_member" "velero" {
  bucket = google_storage_bucket.velero.name
  role   = "roles/storage.objectAdmin"
  member = "serviceAccount:${google_service_account.velero.email}"
}

# ------------------------------------------------------------------ GitHub Actions OIDC
resource "google_iam_workload_identity_pool" "github" {
  workload_identity_pool_id = "github-${var.env}"
  display_name              = "GitHub Actions (${var.env})"
  depends_on                = [google_project_service.this]
}

resource "google_iam_workload_identity_pool_provider" "github" {
  workload_identity_pool_id          = google_iam_workload_identity_pool.github.workload_identity_pool_id
  workload_identity_pool_provider_id = "github"
  display_name                       = "GitHub OIDC"
  attribute_mapping = {
    "google.subject"        = "assertion.sub"
    "attribute.repository"  = "assertion.repository"
    "attribute.ref"         = "assertion.ref"
    "attribute.environment" = "assertion.environment"
  }
  # Only this repository, and for prod only the protected `production` environment.
  attribute_condition = var.env == "prod" ? "assertion.repository == '${var.github_repository}' && assertion.environment == 'production'" : "assertion.repository == '${var.github_repository}'"
  oidc {
    issuer_uri = "https://token.actions.githubusercontent.com"
  }
}

resource "google_service_account" "terraform_ci" {
  account_id   = "terraform-ci"
  display_name = "Terraform plan/apply from GitHub Actions (${var.env})"
}

resource "google_service_account_iam_member" "terraform_ci_wif" {
  service_account_id = google_service_account.terraform_ci.name
  role               = "roles/iam.workloadIdentityUser"
  member             = "principalSet://iam.googleapis.com/${google_iam_workload_identity_pool.github.name}/attribute.repository/${var.github_repository}"
}

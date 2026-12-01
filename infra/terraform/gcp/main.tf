locals {
  labels = { app = "watchman", env = var.env, managed-by = "terraform" }
  services = [
    "aiplatform.googleapis.com",
    "iam.googleapis.com",
    "iamcredentials.googleapis.com",
    "sts.googleapis.com",
    "storage.googleapis.com",
    "cloudkms.googleapis.com",
    "compute.googleapis.com",
    "orgpolicy.googleapis.com",
    "logging.googleapis.com",
  ]
}

resource "google_project_service" "this" {
  for_each           = toset(local.services)
  service            = each.value
  disable_on_destroy = false
}

# India-only resource locations (DPDP; ADR-0005 keeps Gemini calls in asia-south1).
resource "google_org_policy_policy" "locations" {
  count  = var.enforce_location_policy ? 1 : 0
  name   = "projects/${var.project_id}/policies/gcp.resourceLocations"
  parent = "projects/${var.project_id}"
  spec {
    rules {
      values {
        allowed_values = ["in:asia-south1-locations", "in:asia-south2-locations"]
      }
    }
  }
  depends_on = [google_project_service.this]
}

# ------------------------------------------------------------------ KMS (CMEK for backups)
resource "google_kms_key_ring" "backups" {
  name       = "watchman-${var.env}-backups"
  location   = var.region
  depends_on = [google_project_service.this]
}

resource "google_kms_crypto_key" "backups" {
  name            = "backups"
  key_ring        = google_kms_key_ring.backups.id
  rotation_period = "7776000s" # 90 days
  lifecycle {
    prevent_destroy = true
  }
}

data "google_storage_project_service_account" "gcs" {}

resource "google_kms_crypto_key_iam_member" "gcs_uses_key" {
  crypto_key_id = google_kms_crypto_key.backups.id
  role          = "roles/cloudkms.cryptoKeyEncrypterDecrypter"
  member        = "serviceAccount:${data.google_storage_project_service_account.gcs.email_address}"
}

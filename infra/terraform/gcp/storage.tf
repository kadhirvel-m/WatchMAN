# Off-site backups in asia-south1, CMEK-encrypted, versioned, public access blocked.
# Ransomware defence (docs/runbooks/security-incident.md): a 7-day retention policy means even
# a stolen WAL-G/Velero key cannot delete or overwrite recent backups; soft delete adds 30 days.
resource "google_storage_bucket" "wal" {
  name                        = "watchman-${var.env}-wal"
  location                    = upper(var.region)
  storage_class               = "STANDARD"
  uniform_bucket_level_access = true
  public_access_prevention    = "enforced"
  labels                      = local.labels
  versioning {
    enabled = true
  }
  retention_policy {
    retention_period = 604800 # 7 d, unlocked (lock after first DR drill passes)
  }
  soft_delete_policy {
    retention_duration_seconds = 2592000
  }
  encryption {
    default_kms_key_name = google_kms_crypto_key.backups.id
  }
  lifecycle_rule {
    condition {
      age = var.wal_retention_days
    }
    action {
      type = "Delete"
    }
  }
  lifecycle_rule {
    condition {
      num_newer_versions         = 1
      days_since_noncurrent_time = 7
    }
    action {
      type = "Delete"
    }
  }
  lifecycle {
    prevent_destroy = true
  }
  depends_on = [google_kms_crypto_key_iam_member.gcs_uses_key]
}

resource "google_storage_bucket" "velero" {
  name                        = "watchman-${var.env}-velero"
  location                    = upper(var.region)
  uniform_bucket_level_access = true
  public_access_prevention    = "enforced"
  labels                      = local.labels
  versioning {
    enabled = true
  }
  retention_policy {
    retention_period = 604800
  }
  soft_delete_policy {
    retention_duration_seconds = 2592000
  }
  encryption {
    default_kms_key_name = google_kms_crypto_key.backups.id
  }
  lifecycle_rule {
    condition {
      age = 100
    }
    action {
      type = "Delete"
    }
  }
  lifecycle {
    prevent_destroy = true
  }
  depends_on = [google_kms_crypto_key_iam_member.gcs_uses_key]
}

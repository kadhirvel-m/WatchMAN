# Shared dev project on Supabase Cloud. Contains synthetic data only (never customer data).
resource "random_password" "db" {
  length  = 32
  special = false
}

resource "supabase_project" "dev" {
  organization_id   = var.organization_id
  name              = var.project_name
  database_password = random_password.db.result
  region            = var.region
  lifecycle {
    ignore_changes = [database_password]
  }
}

resource "supabase_settings" "dev" {
  project_ref = supabase_project.dev.id

  api = jsonencode({
    db_schema            = "public,storage,graphql_public"
    db_extra_search_path = "public,extensions"
    max_rows             = 1000
  })

  auth = jsonencode({
    site_url                              = var.site_url
    disable_signup                        = true
    jwt_exp                               = 900 # mirrors prod (P06)
    refresh_token_rotation_enabled        = true
    security_refresh_token_reuse_interval = 10
    mfa_totp_enroll_enabled               = true
    mfa_totp_verify_enabled               = true
    password_min_length                   = 12
    external_email_enabled                = true
    mailer_autoconfirm                    = false
  })
}

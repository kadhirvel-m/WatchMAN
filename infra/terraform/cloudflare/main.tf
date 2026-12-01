locals {
  prefix = var.env == "prod" ? "" : "${var.env}."
  host = {
    app     = "${local.prefix}app.${var.zone_name}"     # Next.js control panel / PWA
    api     = "${local.prefix}api.${var.zone_name}"     # gateway REST API + WhatsApp webhook
    auth    = "${local.prefix}auth.${var.zone_name}"    # Supabase GoTrue + Realtime via Kong
    files   = "${local.prefix}files.${var.zone_name}"   # signed, expiring clip/snapshot URLs only
    grafana = "${local.prefix}grafana.${var.zone_name}" # admin (Access)
    argocd  = "${local.prefix}argocd.${var.zone_name}"  # admin (Access)
    studio  = "${local.prefix}studio.${var.zone_name}"  # admin (Access)
    health  = "${local.prefix}health.${var.zone_name}"  # watchdog target (Access service token)
  }
  admin_hosts = ["grafana", "argocd", "studio"]
}

data "cloudflare_zone" "this" {
  account_id = var.account_id
  name       = var.zone_name
}

# ------------------------------------------------------------------------------ Tunnel
# Zero open inbound ports (ADR-0007): cloudflared in the office dials out to Cloudflare.
resource "random_id" "tunnel_secret" {
  byte_length = 35
}

resource "cloudflare_zero_trust_tunnel_cloudflared" "office" {
  account_id = var.account_id
  name       = "watchman-office-${var.env}"
  secret     = random_id.tunnel_secret.b64_std
  config_src = "cloudflare"
}

resource "cloudflare_zero_trust_tunnel_cloudflared_config" "office" {
  account_id = var.account_id
  tunnel_id  = cloudflare_zero_trust_tunnel_cloudflared.office.id

  config {
    warp_routing {
      enabled = false
    }
    ingress_rule {
      hostname = local.host.app
      service  = "http://web.watchman.svc.cluster.local:3000"
    }
    ingress_rule {
      hostname = local.host.api
      path     = "^/(api/v1|webhooks/whatsapp|healthz)(/.*)?$"
      service  = "http://gateway.watchman.svc.cluster.local:8080"
      origin_request {
        connect_timeout    = "5s"
        keep_alive_timeout = "90s"
      }
    }
    ingress_rule {
      hostname = local.host.auth
      path     = "^/(auth|realtime)/v1/.*$"
      service  = "http://supabase-kong.watchman-data.svc.cluster.local:8000"
    }
    ingress_rule {
      hostname = local.host.files
      path     = "^/storage/v1/object/sign/.*$"
      service  = "http://supabase-kong.watchman-data.svc.cluster.local:8000"
    }
    ingress_rule {
      hostname = local.host.grafana
      service  = "http://kube-prometheus-stack-grafana.monitoring.svc.cluster.local:80"
      origin_request {
        access {
          required  = true
          team_name = "watchman"
          aud_tag   = [cloudflare_zero_trust_access_application.admin["grafana"].aud]
        }
      }
    }
    ingress_rule {
      hostname = local.host.argocd
      service  = "http://argocd-server.argocd.svc.cluster.local:80"
      origin_request {
        access {
          required  = true
          team_name = "watchman"
          aud_tag   = [cloudflare_zero_trust_access_application.admin["argocd"].aud]
        }
      }
    }
    ingress_rule {
      hostname = local.host.studio
      service  = "http://supabase-studio.watchman-data.svc.cluster.local:3000"
      origin_request {
        access {
          required  = true
          team_name = "watchman"
          aud_tag   = [cloudflare_zero_trust_access_application.admin["studio"].aud]
        }
      }
    }
    ingress_rule {
      hostname = local.host.health
      path     = "^/healthz$"
      service  = "http://gateway.watchman.svc.cluster.local:8080"
    }
    ingress_rule {
      service = "http_status:404"
    }
  }
}

resource "cloudflare_record" "tunnel" {
  for_each = local.host
  zone_id  = data.cloudflare_zone.this.id
  name     = each.value
  type     = "CNAME"
  content  = "${cloudflare_zero_trust_tunnel_cloudflared.office.id}.cfargotunnel.com"
  proxied  = true
  comment  = "WatchMAN ${var.env} ${each.key} via Cloudflare Tunnel (managed by Terraform)"
}

# ------------------------------------------------------------------------------ Access
resource "cloudflare_zero_trust_access_policy" "staff" {
  account_id = var.account_id
  name       = "watchman-staff-${var.env}"
  decision   = "allow"
  include {
    email = var.admin_emails
  }
  require {
    auth_method = "mfa"
  }
  dynamic "require" {
    for_each = length(var.office_egress_ips) > 0 ? [1] : []
    content {
      ip = var.office_egress_ips
    }
  }
}

resource "cloudflare_zero_trust_access_application" "admin" {
  for_each                   = toset(local.admin_hosts)
  account_id                 = var.account_id
  name                       = "WatchMAN ${var.env} ${each.key}"
  domain                     = local.host[each.key]
  type                       = "self_hosted"
  session_duration           = "8h"
  auto_redirect_to_identity  = true
  app_launcher_visible       = true
  http_only_cookie_attribute = true
  same_site_cookie_attribute = "strict"
  enable_binding_cookie      = true
  policies                   = [cloudflare_zero_trust_access_policy.staff.id]
}

# The external watchdog (infra/watchdog) authenticates with a service token to the health host.
resource "cloudflare_zero_trust_access_service_token" "watchdog" {
  account_id = var.account_id
  name       = "watchman-watchdog-${var.env}"
  duration   = "8760h"
}

resource "cloudflare_zero_trust_access_policy" "watchdog" {
  account_id = var.account_id
  name       = "watchman-watchdog-${var.env}"
  decision   = "non_identity"
  include {
    service_token = [cloudflare_zero_trust_access_service_token.watchdog.id]
  }
}

resource "cloudflare_zero_trust_access_application" "health" {
  account_id       = var.account_id
  name             = "WatchMAN ${var.env} health"
  domain           = local.host.health
  type             = "self_hosted"
  session_duration = "24h"
  policies         = [cloudflare_zero_trust_access_policy.watchdog.id]
}

# ------------------------------------------------------------------------------ Turnstile
resource "cloudflare_turnstile_widget" "login" {
  account_id = var.account_id
  name       = "watchman-login-${var.env}"
  domains    = [local.host.app]
  mode       = "managed"
  region     = "world"
}

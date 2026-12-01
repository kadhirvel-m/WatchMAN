# Zone hardening + WAF managed rules + custom rules + rate limiting (P07, OWASP A05/A07).
# NOTE: managed OWASP ruleset and multi-characteristic rate limiting need a Pro/Business plan.

resource "cloudflare_zone_settings_override" "this" {
  count   = var.env == "prod" ? 1 : 0 # zone-wide settings are owned by the prod stack
  zone_id = data.cloudflare_zone.this.id
  settings {
    ssl                      = "strict"
    min_tls_version          = "1.2"
    tls_1_3                  = "zrt"
    always_use_https         = "on"
    automatic_https_rewrites = "on"
    opportunistic_encryption = "on"
    browser_check            = "on"
    security_level           = "medium"
    email_obfuscation        = "on"
    server_side_exclude      = "on"
    hotlink_protection       = "off"
    ip_geolocation           = "on"
    websockets               = "on"
    security_header {
      enabled            = true
      max_age            = 31536000
      include_subdomains = false # enable only after every subdomain is verified HTTPS-only
      preload            = false
      nosniff            = true
    }
  }
}

resource "cloudflare_ruleset" "waf_managed" {
  count       = var.env == "prod" ? 1 : 0
  zone_id     = data.cloudflare_zone.this.id
  name        = "watchman managed WAF"
  description = "Cloudflare Managed + OWASP Core rulesets"
  kind        = "zone"
  phase       = "http_request_firewall_managed"

  rules {
    action      = "execute"
    description = "Cloudflare Managed Ruleset"
    expression  = "true"
    enabled     = true
    action_parameters {
      id = "efb7b8c949ac4650a09736fc376e9aee"
    }
  }
  rules {
    action      = "execute"
    description = "Cloudflare OWASP Core Ruleset (paranoia 2, block at medium score)"
    # The WhatsApp webhook carries arbitrary user text; it is HMAC-verified by the gateway,
    # so exclude it from OWASP anomaly scoring to avoid dropping customer messages.
    expression = "not (http.request.uri.path eq \"/webhooks/whatsapp\")"
    enabled    = true
    action_parameters {
      id = "4814384a9e5d4991b9815dcfc25d2f1f"
      overrides {
        categories {
          category = "paranoia-level-3"
          enabled  = false
        }
        categories {
          category = "paranoia-level-4"
          enabled  = false
        }
        rules {
          id              = "6179ae15870a4bb7b2d480d4843b323c"
          action          = "block"
          score_threshold = 40
        }
      }
    }
  }
}

resource "cloudflare_ruleset" "waf_custom" {
  count       = var.env == "prod" ? 1 : 0
  zone_id     = data.cloudflare_zone.this.id
  name        = "watchman custom WAF"
  description = "Path denials, method allow-lists, geo challenge"
  kind        = "zone"
  phase       = "http_request_firewall_custom"

  rules {
    action      = "block"
    description = "Never serve repository metadata, dotfiles, lockfiles or source maps"
    expression  = "(starts_with(http.request.uri.path, \"/.\") and not starts_with(http.request.uri.path, \"/.well-known/\")) or ends_with(http.request.uri.path, \".map\") or http.request.uri.path in {\"/package.json\" \"/package-lock.json\" \"/pnpm-lock.yaml\" \"/docker-compose.yml\"}"
    enabled     = true
  }
  rules {
    action      = "block"
    description = "WhatsApp webhook accepts only GET (verify) and POST (events) with JSON"
    expression  = "http.request.uri.path eq \"/webhooks/whatsapp\" and not (http.request.method in {\"GET\" \"POST\"})"
    enabled     = true
  }
  rules {
    action      = "managed_challenge"
    description = "Challenge login traffic from outside India (customers and staff are in India)"
    expression  = "http.host in {\"app.${var.zone_name}\" \"auth.${var.zone_name}\"} and ip.geoip.country ne \"IN\" and not cf.client.bot"
    enabled     = true
  }
  rules {
    action      = "block"
    description = "Block known-bad bots / threat score on API"
    expression  = "http.host eq \"api.${var.zone_name}\" and cf.threat_score gt 30 and http.request.uri.path ne \"/webhooks/whatsapp\""
    enabled     = true
  }
}

resource "cloudflare_ruleset" "rate_limit" {
  count       = var.env == "prod" ? 1 : 0
  zone_id     = data.cloudflare_zone.this.id
  name        = "watchman rate limits"
  description = "API, login and webhook rate limits"
  kind        = "zone"
  phase       = "http_ratelimit"

  rules {
    action      = "block"
    description = "Login / token brute force (P07)"
    expression  = "http.host eq \"auth.${var.zone_name}\" and (starts_with(http.request.uri.path, \"/auth/v1/token\") or starts_with(http.request.uri.path, \"/auth/v1/otp\") or starts_with(http.request.uri.path, \"/auth/v1/recover\"))"
    enabled     = true
    ratelimit {
      characteristics     = ["cf.colo.id", "ip.src"]
      period              = 60
      requests_per_period = var.login_rate_limit_per_minute
      mitigation_timeout  = 600
    }
  }
  rules {
    action      = "block"
    description = "Public API per-IP budget"
    expression  = "http.host eq \"api.${var.zone_name}\" and starts_with(http.request.uri.path, \"/api/\")"
    enabled     = true
    ratelimit {
      characteristics     = ["cf.colo.id", "ip.src"]
      period              = 60
      requests_per_period = var.api_rate_limit_per_minute
      mitigation_timeout  = 300
    }
  }
  rules {
    action      = "block"
    description = "WhatsApp webhook flood guard (signature-verified at origin)"
    expression  = "http.host eq \"api.${var.zone_name}\" and http.request.uri.path eq \"/webhooks/whatsapp\""
    enabled     = true
    ratelimit {
      characteristics     = ["cf.colo.id"]
      period              = 60
      requests_per_period = var.webhook_rate_limit_per_minute
      mitigation_timeout  = 60
    }
  }
}

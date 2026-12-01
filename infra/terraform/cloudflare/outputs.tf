output "tunnel_id" {
  description = "Cloudflare Tunnel ID."
  value       = cloudflare_zero_trust_tunnel_cloudflared.office.id
}

output "tunnel_token" {
  description = "cloudflared token -> SealedSecret watchman-edge/cloudflared-tunnel (key: token)."
  value       = cloudflare_zero_trust_tunnel_cloudflared.office.tunnel_token
  sensitive   = true
}

output "hostnames" {
  description = "Public hostnames served through the tunnel."
  value       = local.host
}

output "turnstile_site_key" {
  description = "Turnstile site key for the web login page (public)."
  value       = cloudflare_turnstile_widget.login.id
}

output "turnstile_secret" {
  description = "Turnstile secret -> GoTrue GOTRUE_SECURITY_CAPTCHA_SECRET."
  value       = cloudflare_turnstile_widget.login.secret
  sensitive   = true
}

output "watchdog_service_token" {
  description = "Access service token for infra/watchdog (wrangler secret put CF_ACCESS_CLIENT_ID / SECRET)."
  value = {
    client_id     = cloudflare_zero_trust_access_service_token.watchdog.client_id
    client_secret = cloudflare_zero_trust_access_service_token.watchdog.client_secret
  }
  sensitive = true
}

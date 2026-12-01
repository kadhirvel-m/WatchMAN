# ADR-0007: Zero open inbound ports — Cloudflare Tunnel + Access; WireGuard for site links

**Date**: 2026-12-01
**Status**: accepted
**Deciders**: Founder, platform engineering

## Context
The production cluster sits in an office on consumer-grade ISPs. Exposed ports invite scanning and
exploitation; a static IP per ISP changes with failover. Admin tools (Grafana, Argo CD, Studio) must
never be reachable anonymously.

## Decision
All HTTP ingress goes through **Cloudflare Tunnel** (cloudflared Deployment dials out; hostnames,
WAF managed rules, rate limits and Turnstile in infra/terraform/cloudflare). Admin hosts require
**Cloudflare Access** (email allow-list + MFA, optional office IP). Kubernetes has a quota of zero
LoadBalancer/NodePort services. The only office WAN port is WireGuard udp/51820 for customer site
connectors (sites can never initiate into the office). Deploys are pull-based (Argo CD); CI
verification uses self-hosted runners inside the cluster.

## Alternatives Considered
### Port-forward 443 to an ingress controller
- **Why not**: open port, DIY DDoS/WAF, certificate juggling across two ISPs.
### Tailscale for everything
- **Pros**: easy admin access.
- **Cons**: public app/API still needs ingress; per-user licensing.
- **Why not**: Cloudflare covers public + admin in one place; WireGuard covers sites without per-site licences.

## Consequences
### Positive
- No public attack surface on the office IPs except WireGuard; WAF/rate limiting at the edge (P07).
### Negative
- Cloudflare is a hard dependency for public reachability (watchdog also runs there; see its README).
### Risks
- Cloudflare account compromise → hardware keys for the account, Terraform-managed config, audit logs.

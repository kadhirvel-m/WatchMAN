# Terraform

Three independent root modules, each with remote state in GCS (`watchman-tfstate`, asia-south1,
versioned) and pinned providers (`.terraform.lock.hcl` committed).

| Module | Manages | Credentials (env only) |
|---|---|---|
| `cloudflare/` | zone DNS for tunnel hostnames, remotely-managed Cloudflare Tunnel + ingress rules, Access apps/policies (staff email + MFA + optional office IPs) for Grafana/Argo CD/Studio, watchdog service token, WAF managed rulesets (Cloudflare Managed + OWASP), custom rules (dotfiles/source maps blocked, webhook method allow-list, non-IN login challenge), rate limiting (login 20/min/IP, API 1200/min/IP, webhook flood guard), Turnstile widget, zone TLS/HSTS settings | `CLOUDFLARE_API_TOKEN` |
| `gcp/` | APIs, India-only location org policy, KMS (90-day rotation), CMEK + versioned + retention-locked buckets for WAL-G and Velero, least-privilege SAs (`ai-brain-vertex` with custom role `aiplatform.endpoints.predict` only; bucket-scoped WAL-G/Velero writers), GitHub OIDC Workload Identity Federation for CI, **optional** L4 GPU overflow pool (MIG size 0 by default) joining k3s over WireGuard | ADC / WIF |
| `supabase-dev/` | Supabase Cloud dev project in ap-south-1 + auth settings mirroring prod | `SUPABASE_ACCESS_TOKEN` |

## Bootstrap (once)
```
gcloud storage buckets create gs://watchman-tfstate --location=asia-south1 \
  --uniform-bucket-level-access --public-access-prevention
gcloud storage buckets update gs://watchman-tfstate --versioning
cd infra/terraform/gcp && terraform init && terraform plan -out tfplan -var-file prod.tfvars
# review, then: terraform apply tfplan
```
CI (`.github/workflows/terraform.yml`) plans on PRs and applies only the saved, reviewed plan
after a second approval (`infra-apply` environment).

## GPU overflow pool (documented option)
`gpu_overflow = { enabled = true, size = 1, machine_type = "g2-standard-8", office_wg_endpoint = "<wan-ip>:51820", k3s_server_url = "https://10.10.10.11:6443" }`
creates VPC + Cloud NAT (no inbound), an L4 instance template (Ubuntu accelerator image with NVIDIA
550 driver) and a regional MIG. Nodes join k3s tainted `watchman.io/cloud=true:NoSchedule`; the
operator sets per-instance metadata (`wg-private-key`, `wg-address`, `wg-hub-public-key`, `k3s-token`)
at scale-up. Use when `GPUSaturated` persists or a GPU node fails (runbook gpu-node-failure).
Capacity: ~110–140 cameras per L4 at 3 fps (operations.md §6).

## Validation
`terraform fmt -check -recursive` and `terraform validate` pass for all three modules against
cloudflare 4.48.0, google 6.12.0, supabase 1.4.1, random 3.6.3 (`make tf-validate`).

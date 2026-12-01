terraform {
  required_version = ">= 1.6.0, < 2.0.0"
  required_providers {
    cloudflare = { source = "cloudflare/cloudflare", version = "~> 4.48" }
    random     = { source = "hashicorp/random", version = "~> 3.6" }
  }
  # State in GCS asia-south1 (versioned, CMEK, uniform access); bucket bootstrapped by infra/terraform/gcp.
  backend "gcs" {
    bucket = "watchman-tfstate"
    prefix = "cloudflare"
  }
}

# Token from CLOUDFLARE_API_TOKEN (scoped: Zone DNS/WAF/Settings edit on the zone,
# Account Cloudflare Tunnel/Access/Turnstile edit). Never in tfvars.
provider "cloudflare" {}

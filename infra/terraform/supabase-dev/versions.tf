terraform {
  required_version = ">= 1.6.0, < 2.0.0"
  required_providers {
    supabase = { source = "supabase/supabase", version = "~> 1.4" }
    random   = { source = "hashicorp/random", version = "~> 3.6" }
  }
  backend "gcs" {
    bucket = "watchman-tfstate"
    prefix = "supabase-dev"
  }
}

# SUPABASE_ACCESS_TOKEN (personal/org access token) from the environment only.
provider "supabase" {}

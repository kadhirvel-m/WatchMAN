output "project_ref" {
  description = "Use with `supabase link --project-ref` and as WM_SUPABASE_URL=https://<ref>.supabase.co."
  value       = supabase_project.dev.id
}

output "database_password" {
  value     = random_password.db.result
  sensitive = true
}

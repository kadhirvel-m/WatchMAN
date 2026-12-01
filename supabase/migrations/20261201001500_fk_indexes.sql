-- =============================================================================
-- WatchMAN 0015 — covering indexes for foreign keys (tenant cascades, RLS
-- filters, profile/alert deletions). Found by tests/11_quality_gates.
-- Tables are empty at first deploy; on a populated database run each statement
-- as CREATE INDEX CONCURRENTLY outside a transaction instead.
-- =============================================================================
create index if not exists ai_provider_configs_tenant_idx   on public.ai_provider_configs (tenant_id) where tenant_id is not null;
create index if not exists alert_acks_tenant_idx            on public.alert_acks (tenant_id);
create index if not exists alert_acks_user_idx              on public.alert_acks (user_id) where user_id is not null;
create index if not exists alert_deliveries_tenant_idx      on public.alert_deliveries (tenant_id);
create index if not exists alert_deliveries_user_idx        on public.alert_deliveries (recipient_user_id) where recipient_user_id is not null;
create index if not exists alert_recipients_tenant_idx      on public.alert_recipients (tenant_id);
create index if not exists alerts_clip_idx                  on public.alerts (clip_id) where clip_id is not null;
create index if not exists alerts_parent_idx                on public.alerts (parent_alert_id) where parent_alert_id is not null;
create index if not exists attendance_tenant_idx            on public.attendance (tenant_id, work_date desc);
create index if not exists camera_status_changes_tenant_idx on public.camera_status_changes (tenant_id, changed_at desc);
create index if not exists commissions_tenant_idx           on public.commissions (tenant_id);
create index if not exists commissions_invoice_idx          on public.commissions (invoice_id) where invoice_id is not null;
create index if not exists conversations_user_fk_idx        on public.conversations (user_id) where user_id is not null;
create index if not exists data_requests_profile_idx        on public.data_requests (subject_profile_id) where subject_profile_id is not null;
create index if not exists feature_flags_tenant_idx         on public.feature_flags (tenant_id) where tenant_id is not null;
create index if not exists idempotency_keys_tenant_idx      on public.idempotency_keys (tenant_id) where tenant_id is not null;
create index if not exists incident_timeline_tenant_idx     on public.incident_timeline (tenant_id) where tenant_id is not null;
create index if not exists integration_runs_tenant_idx      on public.integration_runs (tenant_id, created_at desc);
create index if not exists invoice_lines_tenant_idx         on public.invoice_lines (tenant_id);
create index if not exists invoices_subscription_idx        on public.invoices (subscription_id) where subscription_id is not null;
create index if not exists notification_policies_user_idx   on public.notification_policies (user_id) where user_id is not null;
create index if not exists notifications_inbox_alert_idx    on public.notifications_inbox (alert_id) where alert_id is not null;
create index if not exists notifications_inbox_tenant_idx   on public.notifications_inbox (tenant_id) where tenant_id is not null;
create index if not exists payments_subscription_idx        on public.payments (subscription_id) where subscription_id is not null;
create index if not exists retention_policies_tenant_idx    on public.retention_policies (tenant_id) where tenant_id is not null;
create index if not exists rule_configs_notif_policy_idx    on public.rule_configs (notification_policy_id) where notification_policy_id is not null;
create index if not exists site_connectors_tenant_idx       on public.site_connectors (tenant_id, site_id);
create index if not exists site_surveys_tenant_idx          on public.site_surveys (tenant_id, site_id);
create index if not exists staff_profile_idx                on public.staff (profile_id) where profile_id is not null;
create index if not exists staff_face_templates_consent_idx on public.staff_face_templates (consent_id);
create index if not exists subscription_items_tenant_idx    on public.subscription_items (tenant_id);
create index if not exists subscriptions_dealer_idx         on public.subscriptions (dealer_id) where dealer_id is not null;
create index if not exists support_ticket_comments_tenant_idx on public.support_ticket_comments (tenant_id);
create index if not exists support_tickets_alert_idx        on public.support_tickets (related_alert_id) where related_alert_id is not null;
create index if not exists token_revocations_user_idx       on public.token_revocations (user_id) where user_id is not null;
create index if not exists vehicles_seen_erp_idx            on public.vehicles_seen (erp_record_id) where erp_record_id is not null;

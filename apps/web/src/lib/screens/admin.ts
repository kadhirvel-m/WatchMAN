import type { ScreenDef } from './types';

/** admin: WatchMAN super-admin / support / ops portal (/admin/*). */
export const ADMIN_SCREENS: ScreenDef[] = [
  {
    route: '/admin', key: 'adminOverview', title: 'Platform overview', shell: 'app', perm: 'admin:overview', status: 'v1',
    ops: ['GET /admin/overview', 'GET /admin/system/capacity'],
    edge: ['each panel degrades independently', 'MFA (aal2) required'],
  },
  {
    route: '/admin/tenants', key: 'customers', title: 'Customers', shell: 'app', perm: 'admin:tenants', status: 'v1',
    ops: ['GET /tenants', 'PATCH /tenants/{id}/status'],
    edge: ['grace / read-only / suspended filters', 'shadow-mode tenants'],
  },
  {
    route: '/admin/tenants/new', key: 'customerNew', title: 'Create customer', shell: 'app', perm: 'admin:tenants', status: 'placeholder',
    ops: ['POST /tenants', 'GET /plans', 'GET /dealers'],
    edge: ['slug uniqueness', 'owner invite'],
  },
  {
    route: '/admin/tenants/[id]', key: 'customer360', title: 'Customer 360', shell: 'app', perm: 'admin:tenants', status: 'placeholder',
    ops: ['GET /tenants/{id}', 'GET /sites', 'GET /cameras', 'GET /alerts', 'GET /subscriptions', 'GET /invoices', 'GET /support-tickets', 'GET /ai-usage', 'PATCH /tenants/{id}/status', 'POST /admin/impersonations'],
    edge: ['status change with reason + typed confirm', 'start view-as (read-only)', 'tabs: health, billing, AI cost, tickets, audit'],
  },
  {
    route: '/admin/onboarding', key: 'onboardingPipeline', title: 'Onboarding pipeline', shell: 'app', perm: 'admin:tenants', status: 'placeholder',
    ops: ['GET /tenants', 'GET /site-surveys', 'GET /sites'],
    edge: ['kanban with keyboard moves', 'stalled > 7 days', 'shadow-mode end date'],
  },
  {
    route: '/admin/dealers', key: 'dealersAdmin', title: 'Dealers', shell: 'app', perm: 'admin:dealers', status: 'v1',
    ops: ['GET /dealers'],
    edge: ['inactive dealers'],
  },
  {
    route: '/admin/dealers/new', key: 'dealerNew', title: 'Add dealer', shell: 'app', perm: 'admin:dealers', status: 'placeholder',
    ops: ['POST /dealers'],
    edge: ['GSTIN validation', 'commission bps range'],
  },
  {
    route: '/admin/dealers/[id]', key: 'dealerDetailAdmin', title: 'Dealer', shell: 'app', perm: 'admin:dealers', status: 'placeholder',
    ops: ['PATCH /dealers/{id}', 'GET /dealers/{id}/commissions', 'POST /dealers/{id}/tenants', 'GET /tenants'],
    edge: ['link / unlink tenants', '412 conflict'],
  },
  {
    route: '/admin/commissions', key: 'commissionsAdmin', title: 'Dealer commissions', shell: 'app', perm: 'admin:billing', status: 'placeholder',
    ops: ['GET /dealers', 'GET /dealers/{id}/commissions'],
    edge: ['approve / pay batch (commission manage, platform-only)'],
  },
  {
    route: '/admin/plans', key: 'plansAdmin', title: 'Plans', shell: 'app', perm: 'admin:plans', status: 'v1',
    ops: ['GET /plans', 'PATCH /plans/{id}'],
    edge: ['price change affects next cycle only'],
  },
  {
    route: '/admin/plans/new', key: 'planNew', title: 'New plan', shell: 'app', perm: 'admin:plans', status: 'placeholder',
    ops: ['POST /plans'],
    edge: ['SAC / GST rate', 'retention 30/90/365'],
  },
  {
    route: '/admin/plans/[id]', key: 'planDetail', title: 'Plan', shell: 'app', perm: 'admin:plans', status: 'placeholder',
    ops: ['GET /plans/{id}', 'PATCH /plans/{id}'],
    edge: ['412 conflict', 'deactivate plan in use'],
  },
  {
    route: '/admin/invoices', key: 'invoicing', title: 'Invoicing', shell: 'app', perm: 'admin:billing', status: 'v1',
    ops: ['GET /invoices', 'POST /invoices', 'POST /invoices/{id}/issue', 'POST /admin/sweeps/billing'],
    edge: ['draft vs issued', 'IRN / e-invoice'],
  },
  {
    route: '/admin/invoices/[id]', key: 'invoiceAdmin', title: 'Invoice (admin)', shell: 'app', perm: 'admin:billing', status: 'placeholder',
    ops: ['GET /invoices/{id}', 'GET /invoice-lines', 'POST /invoices/{id}/payments', 'GET /invoices/{id}/pdf'],
    edge: ['no overpayment', 'duplicate method+reference (409)'],
  },
  {
    route: '/admin/dunning', key: 'dunning', title: 'Dunning', shell: 'app', perm: 'admin:billing', status: 'placeholder',
    ops: ['GET /invoices', 'GET /tenants', 'PATCH /tenants/{id}/status', 'POST /admin/sweeps/billing'],
    edge: ['grace countdown (P11: 7 days → read-only → paused)', 'never delete data', 'notice history'],
  },
  {
    route: '/admin/ai', key: 'aiProviders', title: 'AI providers', shell: 'app', perm: 'admin:ai', status: 'v1',
    ops: ['GET /ai-provider-configs', 'PATCH /ai-provider-configs/{id}', 'POST /admin/ai-providers/{provider}/test'],
    edge: ['fallback chain order (A01)', 'circuit open', 'test failure detail'],
  },
  {
    route: '/admin/ai/cost', key: 'aiCost', title: 'AI cost', shell: 'app', perm: 'admin:ai', status: 'placeholder',
    ops: ['GET /ai-usage'],
    edge: ['per-tenant budget 80% warning (A02)', 'provider / task breakdown'],
  },
  {
    route: '/admin/models', key: 'modelRegistry', title: 'Model registry', shell: 'app', perm: 'admin:ai', status: 'placeholder',
    ops: ['GET /admin/models'],
    edge: ['stage badges', 'eval metric deltas', 'backend 501 until implemented'],
  },
  {
    route: '/admin/models/[id]', key: 'modelCanary', title: 'Model rollout & canary', shell: 'app', perm: 'admin:ai', status: 'placeholder',
    ops: ['GET /admin/models', 'POST /admin/models/{id}/rollout'],
    edge: ['one-click rollback with reason (A08)', 'tenant cohort picker', 'canary percent 1–99'],
  },
  {
    route: '/admin/flags', key: 'featureFlags', title: 'Feature flags', shell: 'app', perm: 'admin:flags', status: 'v1',
    ops: ['GET /feature-flags', 'PATCH /feature-flags/{id}'],
    edge: ['kill switches typed confirm', 'tenant overrides'],
  },
  {
    route: '/admin/flags/[id]', key: 'featureFlagDetail', title: 'Feature flag', shell: 'app', perm: 'admin:flags', status: 'placeholder',
    ops: ['GET /feature-flags/{id}', 'PATCH /feature-flags/{id}', 'DELETE /feature-flags/{id}'],
    edge: ['rollout percent slider', '412 conflict'],
  },
  {
    route: '/admin/rule-catalog', key: 'ruleCatalog', title: 'Rule catalog', shell: 'app', perm: 'admin:flags', status: 'placeholder',
    ops: ['GET /rule-definitions', 'PATCH /rule-definitions/{id}'],
    edge: ['internal rules', 'schema edits validated'],
  },
  {
    route: '/admin/emergency', key: 'globalEmergency', title: 'Global emergencies', shell: 'app', perm: 'admin:emergency', status: 'v1',
    ops: ['GET /emergency', 'POST /emergency', 'DELETE /emergency/{id}'],
    edge: ['global scope typed confirm', 'auto-expiry'],
  },
  {
    route: '/admin/incidents', key: 'platformIncidents', title: 'Platform incidents', shell: 'app', perm: 'admin:incidents', status: 'v1',
    ops: ['GET /incidents'],
    edge: ['CERT-In reportable flag', 'affected tenants'],
  },
  {
    route: '/admin/incidents/new', key: 'platformIncidentNew', title: 'Declare incident', shell: 'app', perm: 'admin:incidents', status: 'placeholder',
    ops: ['POST /incidents', 'GET /tenants'],
    edge: ['status page publication'],
  },
  {
    route: '/admin/incidents/[id]', key: 'platformIncident', title: 'Incident & post-mortem', shell: 'app', perm: 'admin:incidents', status: 'placeholder',
    ops: ['GET /incidents/{id}', 'PATCH /incidents/{id}', 'GET /incident-timeline', 'POST /incident-timeline'],
    edge: ['post-mortem template', 'CERT-In 6-hour deadline timer', '412 conflict'],
  },
  {
    route: '/admin/dlq', key: 'dlqReplay', title: 'DLQ replay', shell: 'app', perm: 'admin:health', status: 'placeholder',
    ops: ['GET /admin/dlq', 'POST /admin/dlq/replay'],
    edge: ['dry run first', 'typed confirm for replay', 'redacted previews'],
  },
  {
    route: '/admin/capacity', key: 'capacity', title: 'Capacity', shell: 'app', perm: 'admin:health', status: 'placeholder',
    ops: ['GET /admin/system/capacity'],
    edge: ['Prometheus unavailable per panel', 'GPU > 90% warning'],
  },
  {
    route: '/admin/stream-fleet', key: 'streamFleet', title: 'Stream fleet', shell: 'app', perm: 'admin:health', status: 'placeholder',
    ops: ['GET /admin/stream-fleet', 'GET /camera-health'],
    edge: ['shard down', 'spool growing (P04)', 'backend 501 until implemented'],
  },
  {
    route: '/admin/whatsapp', key: 'whatsappHealth', title: 'WhatsApp template health', shell: 'app', perm: 'admin:health', status: 'placeholder',
    ops: ['GET /admin/whatsapp/templates'],
    edge: ['quality YELLOW/RED (number ban risk)', 'paused / rejected templates with reason'],
  },
  {
    route: '/admin/audit', key: 'platformAudit', title: 'Platform audit', shell: 'app', perm: 'admin:audit', status: 'v1',
    ops: ['GET /audit-logs'],
    edge: ['cross-tenant filter', 'impersonation sessions'],
  },
  {
    route: '/admin/retention', key: 'retentionPolicies', title: 'Retention policies', shell: 'app', perm: 'admin:retention', status: 'placeholder',
    ops: ['GET /retention-policies', 'POST /retention-policies', 'PATCH /retention-policies/{id}', 'DELETE /retention-policies/{id}'],
    edge: ['lowering retention typed confirm', 'legal holds exempt'],
  },
  {
    route: '/admin/view-as', key: 'viewAs', title: 'View as customer', shell: 'app', perm: 'admin:impersonate', status: 'v1',
    ops: ['POST /admin/impersonations', 'DELETE /admin/impersonations/{id}', 'GET /tenants', 'GET /members'],
    edge: ['reason required, audited', 'read-only banner everywhere', 'expiry'],
  },
  {
    route: '/admin/maintenance', key: 'maintenanceAdmin', title: 'Maintenance windows', shell: 'app', perm: 'admin:maintenance', status: 'v1',
    ops: ['GET /maintenance-windows', 'PATCH /maintenance-windows/{id}'],
    edge: ['overlapping windows', 'critical allowed toggle (N06)'],
  },
  {
    route: '/admin/maintenance/new', key: 'maintenanceNew', title: 'Schedule maintenance', shell: 'app', perm: 'admin:maintenance', status: 'placeholder',
    ops: ['POST /maintenance-windows', 'GET /tenants', 'GET /sites'],
    edge: ['start in the past', 'customer notice'],
  },
  {
    route: '/admin/support', key: 'supportDesk', title: 'Support desk', shell: 'app', perm: 'admin:support', status: 'v1',
    ops: ['GET /support-tickets', 'PATCH /support-tickets/{id}'],
    edge: ['SLA breach', 'assignment'],
  },
  {
    route: '/admin/support/[id]', key: 'supportDeskTicket', title: 'Support ticket (desk)', shell: 'app', perm: 'admin:support', status: 'placeholder',
    ops: ['GET /support-tickets/{id}', 'PATCH /support-tickets/{id}', 'GET /support-ticket-comments', 'POST /support-ticket-comments', 'POST /admin/impersonations'],
    edge: ['internal notes', 'view-as from ticket'],
  },
  {
    route: '/admin/health', key: 'systemHealth', title: 'System health', shell: 'app', perm: 'admin:health', status: 'v1',
    ops: ['GET /admin/health'],
    edge: ['stale service reports', 'NATS disconnected'],
  },
  // ---- competitor-study backlog (docs/research/07-backlog.json) ----
  {
    route: '/admin/operator-console', key: 'operatorConsole', title: 'Operator console', shell: 'app', perm: 'admin:support', status: 'placeholder', bl: ['BL-42'],
    ops: ['GET /admin/operator/queue', 'POST /admin/operator/queue/{id}/disposition', 'POST /cameras/{id}/live-sessions', 'POST /deterrence/outputs/{id}/trigger'],
    edge: ['SLA countdown per item', 'per-site SOP card', 'call recording consent', 'dispositions audited'],
  },
  {
    route: '/admin/crime-network', key: 'crimeModeration', title: 'Crime-alert moderation', shell: 'app', perm: 'admin:emergency', status: 'placeholder', bl: ['BL-43'],
    ops: ['GET /admin/crime-alerts', 'PATCH /admin/crime-alerts/{id}'],
    edge: ['faces must be blurred before publish', '30-day auto-expiry', 'reject with note'],
  },
];

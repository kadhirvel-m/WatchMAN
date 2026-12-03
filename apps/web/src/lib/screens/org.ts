import type { ScreenDef } from './types';

/** org: people, roles, staff & consent, billing, privacy, audit, support. */
export const ORG_SCREENS: ScreenDef[] = [
  {
    route: '/users', key: 'users', title: 'Users', shell: 'app', perm: 'users:read', status: 'v1', bl: ['BL-46'],
    ops: ['GET /members', 'DELETE /memberships/{id}'],
    edge: ['cannot change own membership', 'expiring temporary access', 'masked phones'],
  },
  {
    route: '/users/invite', key: 'userInvite', title: 'Invite user', shell: 'app', perm: 'users:write', status: 'placeholder',
    ops: ['POST /invitations', 'GET /roles', 'GET /sites'],
    edge: ['anti-escalation: only roles whose permissions you hold', 'site-scoped grant', 'duplicate phone'],
  },
  {
    route: '/users/[id]', key: 'userDetail', title: 'User', shell: 'app', perm: 'users:read', status: 'placeholder',
    ops: ['GET /members', 'POST /memberships', 'DELETE /memberships/{id}', 'GET /audit-logs'],
    edge: ['revoke with typed confirm', 'reveal phone needs PII permission (audited)'],
  },
  {
    route: '/roles', key: 'roles', title: 'Roles', shell: 'app', perm: 'users:read', status: 'placeholder',
    ops: ['GET /roles', 'DELETE /roles/{id}'],
    edge: ['system roles read-only', 'role in use cannot be deleted'],
  },
  {
    route: '/roles/new', key: 'roleNew', title: 'New custom role', shell: 'app', perm: 'roles:manage', status: 'placeholder',
    ops: ['POST /roles', 'GET /permissions'],
    edge: ['platform-only permissions excluded', 'key format validation'],
  },
  {
    route: '/roles/[id]', key: 'permissionMatrix', title: 'Role permission matrix', shell: 'app', perm: 'users:read', status: 'placeholder',
    ops: ['GET /roles', 'PATCH /roles/{id}', 'GET /permissions'],
    edge: ['sensitive permissions flagged', 'grant only what you hold', '412 conflict'],
  },
  {
    route: '/staff', key: 'staff', title: 'Staff', shell: 'app', perm: 'staff:read', status: 'v1',
    ops: ['GET /staff', 'GET /staff-consents'],
    edge: ['consent status chips', 'left staff archived'],
  },
  {
    route: '/staff/new', key: 'staffNew', title: 'Add staff member', shell: 'app', perm: 'staff:write', status: 'placeholder',
    ops: ['POST /staff', 'GET /sites'],
    edge: ['employee code uniqueness', 'Tamil names'],
  },
  {
    route: '/staff/[id]', key: 'staffDetail', title: 'Staff member', shell: 'app', perm: 'staff:read', status: 'placeholder',
    ops: ['GET /staff/{id}', 'PATCH /staff/{id}', 'DELETE /staff/{id}', 'GET /attendance'],
    edge: ['412 conflict', 'delete triggers template deletion'],
  },
  {
    route: '/staff/[id]/consent', key: 'staffConsent', title: 'Staff consent', shell: 'app', perm: 'staff:read', status: 'placeholder',
    ops: ['GET /staff-consents', 'POST /staff-consents', 'POST /staff-consents/{id}/withdraw', 'GET /storage/signed-url'],
    edge: ['withdrawal deletes face templates within 24 h (P10)', 'notice version', 'signed paper upload'],
  },
  {
    route: '/staff/[id]/face', key: 'faceEnrolment', title: 'Face enrolment', shell: 'app', perm: 'consent:manage', status: 'placeholder',
    ops: ['POST /staff/{id}/face-templates', 'DELETE /staff/{id}/face-templates', 'GET /staff-consents'],
    edge: ['blocked without active face_attendance consent (409)', 'per-photo rejection reasons', 'camera capture vs upload', 'backend 501 until implemented'],
  },
  {
    route: '/billing', key: 'billingOverview', title: 'Billing overview', shell: 'app', perm: 'billing:read', status: 'v1',
    ops: ['GET /subscriptions', 'GET /plans', 'GET /invoices'],
    edge: ['grace / read-only / paused banners (P11)', 'billing reachable while frozen'],
  },
  {
    route: '/billing/invoices', key: 'invoices', title: 'Invoices', shell: 'app', perm: 'billing:read', status: 'placeholder',
    ops: ['GET /invoices', 'GET /invoices/{id}/pdf'],
    edge: ['overdue highlight', 'GST PDF download'],
  },
  {
    route: '/billing/invoices/[id]', key: 'invoiceDetail', title: 'Invoice', shell: 'app', perm: 'billing:read', status: 'placeholder',
    ops: ['GET /invoices/{id}', 'GET /invoice-lines', 'GET /invoices/{id}/pdf', 'POST /invoices/{id}/payment-link', 'GET /payments'],
    edge: ['pay online (Razorpay link)', 'partially paid', 'void invoice'],
  },
  {
    route: '/billing/payments', key: 'payments', title: 'Payments', shell: 'app', perm: 'billing:read', status: 'placeholder',
    ops: ['GET /payments'],
    edge: ['failed mandate', 'refunds'],
  },
  {
    route: '/billing/plan', key: 'planChange', title: 'Change plan', shell: 'app', perm: 'billing:retention', status: 'placeholder',
    ops: ['GET /plans', 'GET /subscriptions', 'POST /subscriptions/{id}/plan-change'],
    edge: ['preview proration + GST before confirm', 'downgrade below usage needs approval', 'min term'],
  },
  {
    route: '/billing/retention', key: 'retentionTiers', title: 'Video retention', shell: 'app', perm: 'billing:read', status: 'placeholder',
    ops: ['GET /tenants/{id}/retention', 'PUT /tenants/{id}/retention'],
    edge: ['lowering deletes footage → typed confirm (confirm_data_loss)', 'plan limit', 'legal holds keep footage'],
  },
  {
    route: '/privacy', key: 'privacyRequests', title: 'Privacy (DPDP) requests', shell: 'app', perm: 'privacy:read', status: 'v1', bl: ['BL-09'],
    ops: ['GET /data-requests', 'GET /retention-policies'],
    edge: ['due-date SLA', 'overdue', 'QR intake requests arrive in this queue with SLA'],
  },
  {
    route: '/privacy/new', key: 'privacyRequestNew', title: 'Log privacy request', shell: 'app', perm: 'privacy:manage', status: 'placeholder',
    ops: ['POST /data-requests', 'GET /staff'],
    edge: ['subject types (visitor / staff / customer)', 'received channel'],
  },
  {
    route: '/privacy/[id]', key: 'privacyRequestDetail', title: 'Privacy request', shell: 'app', perm: 'privacy:read', status: 'placeholder',
    ops: ['GET /data-requests/{id}', 'POST /data-requests/{id}/verify', 'POST /data-requests/{id}/execute', 'POST /data-requests/{id}/reject', 'GET /data-requests/{id}/certificate'],
    edge: ['legal hold blocks erasure (P09)', 'typed confirm for execute', 'certificate download'],
  },
  {
    route: '/legal-holds', key: 'legalHolds', title: 'Legal holds', shell: 'app', perm: 'legal_hold:read', status: 'placeholder',
    ops: ['GET /legal-holds', 'POST /legal-holds'],
    edge: ['place needs owner (legal hold manage)', 'scope: alerts / clips / incident'],
  },
  {
    route: '/legal-holds/[id]', key: 'legalHoldDetail', title: 'Legal hold', shell: 'app', perm: 'legal_hold:read', status: 'placeholder',
    ops: ['GET /legal-holds/{id}', 'PATCH /legal-holds/{id}'],
    edge: ['release with typed confirm and reason', '412 conflict'],
  },
  {
    route: '/audit', key: 'auditLog', title: 'Audit log', shell: 'app', perm: 'audit:read', status: 'v1',
    ops: ['GET /audit-logs'],
    edge: ['filters (actor, action, resource, date)', 'impersonated actions marked', 'CSV export'],
  },
  {
    route: '/audit/[id]', key: 'auditEntry', title: 'Audit entry', shell: 'app', perm: 'audit:read', status: 'placeholder',
    ops: ['GET /audit-logs/{id}'],
    edge: ['content hash shown', 'details JSON viewer'],
  },
  {
    route: '/support', key: 'supportTickets', title: 'Support tickets', shell: 'app', perm: 'support:read', status: 'placeholder',
    ops: ['GET /support-tickets'],
    edge: ['status filter', 'SLA'],
  },
  {
    route: '/support/new', key: 'supportTicketNew', title: 'New support ticket', shell: 'app', perm: 'support:create', status: 'placeholder',
    ops: ['POST /support-tickets', 'POST /site-surveys/photos'],
    edge: ['attach screenshot', 'allowed while read-only (P11)'],
  },
  {
    route: '/support/[id]', key: 'supportTicket', title: 'Support ticket', shell: 'app', perm: 'support:read', status: 'placeholder',
    ops: ['GET /support-tickets/{id}', 'PATCH /support-tickets/{id}', 'GET /support-ticket-comments', 'POST /support-ticket-comments'],
    edge: ['internal notes never shown to customers', 'reopen'],
  },
  // ---- competitor-study backlog (docs/research/07-backlog.json) ----
  {
    route: '/privacy/signage', key: 'privacySignage', title: 'CCTV signage generator', shell: 'app', perm: 'privacy:read', status: 'placeholder', bl: ['BL-09'],
    ops: ['POST /privacy/signage', 'GET /sites'],
    edge: ['A4 / A3, Tamil + English', 'grievance contact', 'QR opens the public intake form'],
  },
  {
    route: '/privacy/register', key: 'privacyRegister', title: 'Purpose & retention register', shell: 'app', perm: 'privacy:read', status: 'placeholder', bl: ['BL-09'],
    ops: ['GET /privacy/register'],
    edge: ['PDF export for audits', 'cameras without signage flagged'],
  },
  {
    route: '/sso', key: 'singleSignOn', title: 'Single sign-on', shell: 'app', perm: 'roles:manage', status: 'placeholder', bl: ['BL-46'],
    ops: ['GET /sso/config', 'PUT /sso/config'],
    edge: ['client secret write-only', 'enforced SSO keeps a break-glass owner', 'OIDC vs SAML fields', 'SCIM optional'],
  },
];

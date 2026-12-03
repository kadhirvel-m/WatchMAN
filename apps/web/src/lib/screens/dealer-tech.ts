import type { ScreenDef } from './types';

/** dealer-tech: dealer portal (/dealer/*) and technician portal (/tech/*). */
export const DEALER_TECH_SCREENS: ScreenDef[] = [
  {
    route: '/dealer', key: 'dealerOverview', title: 'Dealer overview', shell: 'app', perm: 'dealer:customers', status: 'v1',
    ops: ['GET /dealers', 'GET /tenants', 'GET /dealer-leads', 'GET /dealers/{id}/commissions'],
    edge: ['v1 page shows the customer list: move it to /dealer/customers', 'no events/clips/PII for dealers'],
  },
  {
    route: '/dealer/customers', key: 'dealerCustomers', title: 'Customers', shell: 'app', perm: 'dealer:customers', status: 'placeholder',
    ops: ['GET /tenants', 'GET /sites'],
    edge: ['grace / read-only customers', 'site health only (no video)'],
  },
  {
    route: '/dealer/customers/[id]', key: 'dealerCustomer', title: 'Customer', shell: 'app', perm: 'dealer:customers', status: 'placeholder', bl: ['BL-02', 'BL-20'],
    ops: ['GET /tenants/{id}', 'GET /sites', 'GET /site-surveys', 'POST /invitations', 'GET /recorders/{id}/health', 'GET /analytics/cameras/quality'],
    edge: ['manage customer users (member manage at dealer scope)', 'unlinked customer → 404'],
  },
  {
    route: '/dealer/leads', key: 'dealerLeads', title: 'Leads', shell: 'app', perm: 'dealer:leads', status: 'v1',
    ops: ['GET /dealer-leads', 'PATCH /dealer-leads/{id}'],
    edge: ['follow-up overdue', 'pipeline board'],
  },
  {
    route: '/dealer/leads/new', key: 'dealerLeadNew', title: 'New lead', shell: 'app', perm: 'dealer:leads', status: 'placeholder',
    ops: ['POST /dealer-leads'],
    edge: ['phone or email required', 'duplicate business'],
  },
  {
    route: '/dealer/leads/[id]', key: 'dealerLead', title: 'Lead', shell: 'app', perm: 'dealer:leads', status: 'placeholder',
    ops: ['GET /dealer-leads/{id}', 'PATCH /dealer-leads/{id}', 'DELETE /dealer-leads/{id}'],
    edge: ['convert to customer → onboard', 'lost reason required', '412 conflict'],
  },
  {
    route: '/dealer/onboard', key: 'dealerOnboard', title: 'Onboard customer', shell: 'app', perm: 'dealer:onboard', status: 'v1',
    ops: ['POST /tenants', 'POST /invitations', 'POST /site-surveys'],
    edge: ['wizard resume', 'slug taken'],
  },
  {
    route: '/dealer/commissions', key: 'dealerCommissions', title: 'Commissions', shell: 'app', perm: 'dealer:commissions', status: 'v1',
    ops: ['GET /dealers/{id}/commissions'],
    edge: ['pending vs approved vs paid'],
  },
  {
    route: '/dealer/payouts', key: 'dealerPayouts', title: 'Payouts', shell: 'app', perm: 'dealer:commissions', status: 'placeholder',
    ops: ['GET /dealers/{id}/commissions'],
    edge: ['TDS deduction shown', 'bank details missing'],
  },
  {
    route: '/dealer/devices', key: 'dealerDevices', title: 'Devices & stock', shell: 'app', perm: 'dealer:customers', status: 'placeholder',
    ops: ['GET /inventory', 'GET /site-connectors'],
    edge: ['RMA items', 'assigned to technician', 'backend 501 until implemented'],
  },
  {
    route: '/dealer/support', key: 'dealerSupport', title: 'Dealer support', shell: 'app', perm: 'support:read', status: 'placeholder',
    ops: ['GET /support-tickets', 'POST /support-tickets'],
    edge: ['tickets on behalf of customers'],
  },
  {
    route: '/dealer/training', key: 'dealerTraining', title: 'Training', shell: 'app', perm: 'dealer:leads', status: 'placeholder',
    ops: ['static:training-modules'],
    edge: ['video unavailable offline', 'progress per user (local)'],
  },
  {
    route: '/dealer/profile', key: 'dealerProfile', title: 'Dealer profile', shell: 'app', perm: 'dealer:leads', status: 'placeholder',
    ops: ['GET /dealers', 'PATCH /dealers/{id}'],
    edge: ['edit needs dealer write', 'GSTIN / bank details'],
  },
  {
    route: '/tech', key: 'techJobs', title: 'Jobs', shell: 'app', perm: 'tech:surveys', status: 'v1', bl: ['BL-02', 'BL-20'],
    ops: ['GET /technician/jobs'],
    edge: ['today / upcoming / done', 'offline cached list', 'auto-opened health / image-quality tickets'],
  },
  {
    route: '/tech/jobs/[id]', key: 'techJob', title: 'Job', shell: 'app', perm: 'tech:surveys', status: 'placeholder',
    ops: ['GET /technician/jobs/{id}', 'GET /technician/jobs/{id}/connector', 'GET /technician/speed-test', 'POST /technician/speed-test'],
    edge: ['connector enrolment code single-use (30 min)', 'navigate to site', 'job reassigned'],
  },
  {
    route: '/tech/surveys/[id]', key: 'siteSurvey', title: 'Site survey', shell: 'app', perm: 'tech:surveys', status: 'v1',
    ops: ['GET /site-surveys/{id}', 'PATCH /site-surveys/{id}', 'POST /site-surveys/photos'],
    edge: ['photo ≤ 5 MB JPEG/PNG/WebP', 'upload queued offline', '412 conflict'],
  },
  {
    route: '/tech/jobs/[id]/checklist', key: 'installChecklist', title: 'Install checklist', shell: 'app', perm: 'tech:checklist', status: 'placeholder',
    ops: ['GET /site-surveys/{id}', 'PATCH /site-surveys/{id}'],
    edge: ['required items block completion', 'notes per item', 'offline edits merge'],
  },
  {
    route: '/tech/jobs/[id]/commissioning', key: 'cameraCommissioning', title: 'Camera commissioning', shell: 'app', perm: 'tech:checklist', status: 'placeholder', bl: ['BL-21', 'BL-36'],
    ops: ['POST /recorders/test', 'POST /recorders/discover', 'GET /cameras', 'GET /cameras/{id}/snapshot', 'POST /cameras/{id}/reconnect', 'PATCH /cameras/{id}', 'POST /placement-scores', 'GET /technician/speed-test'],
    edge: ['aiming with live snapshot', 'auth_failed lockout risk (V02)', 'bandwidth test'],
  },
  {
    route: '/tech/offline', key: 'offlineQueue', title: 'Offline queue', shell: 'app', perm: 'tech:surveys', status: 'placeholder',
    ops: ['client:offline-queue'],
    edge: ['retry failed uploads', 'conflict on sync (412) → choose version', 'storage quota'],
  },
  {
    route: '/tech/parts', key: 'techParts', title: 'Parts', shell: 'app', perm: 'tech:surveys', status: 'placeholder',
    ops: ['GET /inventory'],
    edge: ['assigned to me', 'mark installed'],
  },
  {
    route: '/tech/profile', key: 'techProfile', title: 'Technician profile', shell: 'app', perm: 'tech:surveys', status: 'placeholder',
    ops: ['GET /me', 'PATCH /me'],
    edge: ['language', 'availability'],
  },
  // ---- competitor-study backlog (docs/research/07-backlog.json) ----
  {
    route: '/tech/jobs/[id]/placement', key: 'placementScorer', title: 'Camera placement scorer', shell: 'app', perm: 'tech:checklist', status: 'placeholder', bl: ['BL-36'],
    ops: ['POST /placement-scores', 'GET /cameras/{id}/snapshot', 'GET /cameras'],
    edge: ['pass / warn / fail with reasons', 'override needs a reason', 'works on 360 px with live snapshot'],
  },
];

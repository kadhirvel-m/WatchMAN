import { describe, expect, it } from 'vitest';
import type { GatewayMe } from '@/lib/api/types';
import { adaptGatewayMe, mapGatewayPermissions } from './gateway-adapter';

const T1 = '11111111-1111-4111-8111-111111111111';
const T2 = '22222222-2222-4222-8222-222222222222';

describe('gateway → UI permission adapter', () => {
  it('maps singular gateway permissions to UI permissions', () => {
    const p = mapGatewayPermissions(['alert:read', 'alert:ack', 'camera:live_view', 'member:manage']);
    expect(p).toEqual(expect.arrayContaining(['alerts:read', 'alerts:ack', 'cameras:live', 'users:write', 'dashboard:view']));
    expect(p).not.toContain('alerts:read_x');
  });
  it('passes through permissions already in the UI vocabulary', () => {
    expect(mapGatewayPermissions(['alerts:read'])).toContain('alerts:read');
  });
  it('technician portal requires the technician persona', () => {
    expect(mapGatewayPermissions(['survey:read'], ['tenant_owner'])).not.toContain('tech:surveys');
    expect(mapGatewayPermissions(['survey:read'], ['technician'])).toContain('tech:surveys');
  });
});

describe('adaptGatewayMe (enriched GET /me, contract v1.1)', () => {
  const tenant = (id: string, name: string, vertical: string, permissions: string[], roles: string[]) => ({ id, tenant_id: id, name, vertical, permissions, roles });
  const raw: GatewayMe = {
    user_id: 'u1',
    auth_method: 'jwt',
    display_name: 'Lakshmi',
    locale: 'ta',
    is_platform_staff: false,
    phone_last4: '3210',
    roles: ['tenant_owner', 'viewer'],
    permissions: ['alert:read', 'alert:ack', 'member:manage'],
    verticals: ['jewellery', 'logistics'],
    sites: [],
    grants: [
      { role: 'tenant_owner', scope_type: 'tenant', tenant_id: T1, permissions: ['alert:read', 'alert:ack', 'member:manage'] },
      { role: 'viewer', scope_type: 'tenant', tenant_id: T2, permissions: ['alert:read'] },
      { role: 'viewer', scope_type: 'tenant', tenant_id: T2, permissions: ['camera:read'], expires_at: '2000-01-01T00:00:00Z' },
    ],
    tenants: [tenant(T1, 'Lakshmi Jewellers', 'jewellery', ['alert:read', 'alert:ack', 'member:manage'], ['tenant_owner']), tenant(T2, 'Kaveri', 'logistics', ['alert:read'], ['viewer'])],
    profile: { full_name: 'Lakshmi', email: 'l@x.in', phone_e164: '+919876543210', locale: 'ta' },
  };

  it('scopes permissions to the active tenant only (P05)', () => {
    const owner = adaptGatewayMe(raw, { tenantId: T1 });
    expect(owner.permissions).toContain('users:write');
    const viewer = adaptGatewayMe(raw, { tenantId: T2 });
    expect(viewer.permissions).not.toContain('users:write');
    expect(viewer.permissions).not.toContain('alerts:ack');
    expect(viewer.permissions).not.toContain('cameras:read'); // expired grant ignored
    expect(viewer.active_tenant_id).toBe(T2);
  });
  it('prefers the tenant the gateway resolved from X-WM-Tenant-Id', () => {
    expect(adaptGatewayMe({ ...raw, tenant_id: T2 }, { tenantId: T1 }).active_tenant_id).toBe(T2);
  });
  it('falls back to the first tenant for an unknown tenant cookie; masks phone; owner needs MFA; names come from /me', () => {
    const me = adaptGatewayMe(raw, { tenantId: 'bogus' });
    expect(me.active_tenant_id).toBe(T1);
    expect(me.user.phone_last4).toBe('3210');
    expect(me.user.locale).toBe('ta');
    expect(me.mfa_required).toBe(true);
    expect(me.tenants.map((t) => t.name)).toEqual(['Lakshmi Jewellers', 'Kaveri']);
  });
  it('a view-as principal (read_only + impersonated_by) is read-only in the UI', () => {
    const me = adaptGatewayMe({ ...raw, tenants: [raw.tenants[0]!], tenant_id: T1, read_only: true, impersonated_by: 'staff-1' }, { tenantId: null });
    expect(me.view_as).toEqual({ tenant_id: T1, tenant_name: 'Lakshmi Jewellers', impersonated_by: 'staff-1' });
    expect(me.permissions).toContain('alerts:read');
    expect(me.permissions).not.toContain('alerts:ack');
    expect(me.permissions).not.toContain('users:write');
    expect(adaptGatewayMe(raw, { tenantId: T1 }).view_as).toBeNull();
  });
  it('platform staff without tenants keep their global permissions', () => {
    const staff: GatewayMe = { ...raw, is_platform_staff: true, tenants: [], roles: ['support_agent'], permissions: ['platform:impersonate', 'support_ticket:manage'], grants: [{ role: 'support_agent', scope_type: 'global', permissions: ['platform:impersonate', 'support_ticket:manage'] }] };
    const me = adaptGatewayMe(staff, { tenantId: null });
    expect(me.permissions).toEqual(expect.arrayContaining(['admin:impersonate', 'admin:support']));
    expect(me.active_tenant_id).toBeNull();
    expect(me.mfa_required).toBe(true);
  });
});

import { describe, expect, it } from 'vitest';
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

describe('adaptGatewayMe', () => {
  const raw = {
    user_id: 'u1',
    is_platform_staff: false,
    grants: [
      { role: 'tenant_owner', scope_type: 'tenant' as const, tenant_id: T1, permissions: ['alert:read', 'alert:ack', 'member:manage'] },
      { role: 'viewer', scope_type: 'tenant' as const, tenant_id: T2, permissions: ['alert:read'] },
      { role: 'viewer', scope_type: 'tenant' as const, tenant_id: T2, permissions: ['camera:read'], expires_at: '2000-01-01T00:00:00Z' },
    ],
    profile: { full_name: 'Lakshmi', email: 'l@x.in', phone_e164: '+919876543210', locale: 'ta' },
  };
  const names = { [T1]: { id: T1, name: 'Lakshmi Jewellers', vertical: 'jewellery' as const }, [T2]: { id: T2, name: 'Kaveri', vertical: 'logistics' as const } };

  it('scopes permissions to the active tenant only (P05)', () => {
    const owner = adaptGatewayMe(raw, { tenantId: T1, viewAs: null, tenantNames: names });
    expect(owner.permissions).toContain('users:write');
    const viewer = adaptGatewayMe(raw, { tenantId: T2, viewAs: null, tenantNames: names });
    expect(viewer.permissions).not.toContain('users:write');
    expect(viewer.permissions).not.toContain('alerts:ack');
    expect(viewer.permissions).not.toContain('cameras:read'); // expired grant ignored
    expect(viewer.active_tenant_id).toBe(T2);
  });
  it('falls back to the first tenant for an unknown tenant cookie; masks phone; owner needs MFA', () => {
    const me = adaptGatewayMe(raw, { tenantId: 'bogus', viewAs: null, tenantNames: names });
    expect(me.active_tenant_id).toBe(T1);
    expect(me.user.phone_last4).toBe('3210');
    expect(me.user.locale).toBe('ta');
    expect(me.mfa_required).toBe(true);
    expect(me.tenants.map((t) => t.name)).toEqual(['Lakshmi Jewellers', 'Kaveri']);
  });
  it('view-as only for impersonation-capable staff, read-only', () => {
    const staff = { user_id: 's', is_platform_staff: true, grants: [{ role: 'support_agent', scope_type: 'global' as const, permissions: ['platform:impersonate', 'support_ticket:manage'] }] };
    const me = adaptGatewayMe(staff, { tenantId: null, viewAs: T1, tenantNames: names });
    expect(me.view_as?.tenant_name).toBe('Lakshmi Jewellers');
    expect(me.permissions).toContain('alerts:read');
    expect(me.permissions).not.toContain('alerts:ack');
    expect(me.mfa_required).toBe(true);
    const nobody = adaptGatewayMe({ ...raw }, { tenantId: T1, viewAs: T2, tenantNames: names });
    expect(nobody.view_as).toBeNull();
  });
});

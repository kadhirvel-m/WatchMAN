import type { PermissionRequirement } from '@/lib/rbac/check';
import { can } from '@/lib/rbac/check';

export type NavIcon =
  | 'gauge' | 'building' | 'cctv' | 'shapes' | 'sliders' | 'bell' | 'history' | 'bot' | 'chart' | 'users' | 'plug' | 'megaphone'
  | 'shield' | 'wallet' | 'lock' | 'siren' | 'scroll' | 'globe' | 'store' | 'tag' | 'receipt' | 'flag' | 'cpu' | 'alert' | 'life'
  | 'server' | 'wrench' | 'eye' | 'handshake' | 'coins' | 'target' | 'clipboard' | 'wall';

export interface NavItem {
  href: string;
  key: string;
  icon: NavIcon;
  perm: PermissionRequirement;
}
export interface NavGroup {
  key: 'admin' | 'monitor' | 'configure' | 'insights' | 'organisation' | 'dealer' | 'technician';
  items: NavItem[];
}

export const NAV: NavGroup[] = [
  {
    key: 'admin',
    items: [
      { href: '/admin', key: 'adminOverview', icon: 'globe', perm: 'admin:overview' },
      { href: '/admin/tenants', key: 'tenants', icon: 'store', perm: 'admin:tenants' },
      { href: '/admin/dealers', key: 'dealers', icon: 'handshake', perm: 'admin:dealers' },
      { href: '/admin/plans', key: 'plans', icon: 'tag', perm: 'admin:plans' },
      { href: '/admin/invoices', key: 'invoices', icon: 'receipt', perm: 'admin:billing' },
      { href: '/admin/flags', key: 'flags', icon: 'flag', perm: 'admin:flags' },
      { href: '/admin/ai', key: 'aiProviders', icon: 'cpu', perm: 'admin:ai' },
      { href: '/admin/emergency', key: 'globalEmergency', icon: 'siren', perm: 'admin:emergency' },
      { href: '/admin/incidents', key: 'incidents', icon: 'alert', perm: 'admin:incidents' },
      { href: '/admin/support', key: 'support', icon: 'life', perm: 'admin:support' },
      { href: '/admin/audit', key: 'auditExplorer', icon: 'scroll', perm: 'admin:audit' },
      { href: '/admin/health', key: 'systemHealth', icon: 'server', perm: 'admin:health' },
      { href: '/admin/maintenance', key: 'maintenance', icon: 'wrench', perm: 'admin:maintenance' },
      { href: '/admin/view-as', key: 'viewAs', icon: 'eye', perm: 'admin:impersonate' },
    ],
  },
  {
    key: 'monitor',
    items: [
      { href: '/dashboard', key: 'dashboard', icon: 'gauge', perm: 'dashboard:view' },
      { href: '/live', key: 'liveWall', icon: 'wall', perm: 'cameras:live' },
      { href: '/alerts', key: 'alerts', icon: 'bell', perm: 'alerts:read' },
      { href: '/events', key: 'events', icon: 'history', perm: 'events:read' },
      { href: '/cameras', key: 'cameras', icon: 'cctv', perm: 'cameras:read' },
      { href: '/assistant', key: 'assistant', icon: 'bot', perm: 'assistant:use' },
    ],
  },
  {
    key: 'configure',
    items: [
      { href: '/sites', key: 'sites', icon: 'building', perm: 'sites:read' },
      { href: '/rules', key: 'rules', icon: 'sliders', perm: 'rules:read' },
      { href: '/notifications', key: 'notifications', icon: 'megaphone', perm: 'notifications:read' },
      { href: '/integrations', key: 'integrations', icon: 'plug', perm: 'integrations:read' },
      { href: '/emergency', key: 'emergency', icon: 'siren', perm: 'emergency:read' },
    ],
  },
  {
    key: 'insights',
    items: [{ href: '/reports', key: 'reports', icon: 'chart', perm: 'reports:read' }],
  },
  {
    key: 'organisation',
    items: [
      { href: '/staff', key: 'staff', icon: 'users', perm: 'staff:read' },
      { href: '/users', key: 'usersRoles', icon: 'shield', perm: 'users:read' },
      { href: '/billing', key: 'billing', icon: 'wallet', perm: 'billing:read' },
      { href: '/privacy', key: 'privacy', icon: 'lock', perm: 'privacy:read' },
      { href: '/audit', key: 'audit', icon: 'scroll', perm: 'audit:read' },
    ],
  },
  {
    key: 'dealer',
    items: [
      { href: '/dealer', key: 'customers', icon: 'store', perm: 'dealer:customers' },
      { href: '/dealer/onboard', key: 'onboard', icon: 'handshake', perm: 'dealer:onboard' },
      { href: '/dealer/leads', key: 'leads', icon: 'target', perm: 'dealer:leads' },
      { href: '/dealer/commissions', key: 'commissions', icon: 'coins', perm: 'dealer:commissions' },
    ],
  },
  {
    key: 'technician',
    items: [{ href: '/tech', key: 'surveys', icon: 'clipboard', perm: 'tech:surveys' }],
  },
];

/** Navigation filtered to the user's permissions (empty groups removed). */
export function visibleNav(perms: readonly string[]): NavGroup[] {
  return NAV.map((g) => ({ ...g, items: g.items.filter((i) => can(perms, i.perm)) })).filter((g) => g.items.length > 0);
}

/** Landing page for a user: first portal they can access. */
export function homeFor(perms: readonly string[], viewingAs = false): string {
  if (viewingAs && can(perms, 'dashboard:view')) return '/dashboard';
  for (const [perm, href] of [
    ['admin:overview', '/admin'],
    ['dashboard:view', '/dashboard'],
    ['dealer:customers', '/dealer'],
    ['tech:surveys', '/tech'],
  ] as const) {
    if (can(perms, perm)) return href;
  }
  return '/forbidden';
}

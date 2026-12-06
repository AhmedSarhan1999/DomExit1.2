import { UserProfile } from '../types';

export type StaffModuleKey =
  | 'dashboard'
  | 'pipeline'
  | 'legal_audit'
  | 'packaging'
  | 'matchmaker'
  | 'closing'
  | 'brokers'
  | 'archive_logs'
  | 'test_data'
  | 'profile';

const ALWAYS_ALLOWED_EMPLOYEE_MODULES = new Set<StaffModuleKey>(['dashboard', 'pipeline', 'profile']);
const OWNER_ONLY_MODULES = new Set<StaffModuleKey>(['brokers', 'archive_logs', 'test_data']);

/**
 * Checks whether an authenticated staff user is permitted to access a CRM module.
 * Mirrors backend `hasEmployeeModuleAccess` in `backend/src/lib/rbac.ts`.
 */
export function hasEmployeeModuleAccess(user: UserProfile | null | undefined, moduleKey: StaffModuleKey): boolean {
  if (!user) return false;
  if (user.role === 'owner' || user.role === 'admin') return true;
  if (user.role !== 'employee') return false;
  if (OWNER_ONLY_MODULES.has(moduleKey)) return false;
  if (ALWAYS_ALLOWED_EMPLOYEE_MODULES.has(moduleKey)) return true;

  const perms = [
    ...(Array.isArray(user.permissions) ? user.permissions : []),
    ...(Array.isArray(user.modules) ? user.modules : []),
  ]
    .map((p) => String(p || '').trim().toLowerCase())
    .filter(Boolean);

  if (perms.includes('*')) return true;
  if (moduleKey === 'packaging') {
    return perms.includes('packaging') || perms.includes('catalog');
  }
  if (moduleKey === 'matchmaker') {
    return perms.includes('matchmaker') || perms.includes('buyer_matching');
  }
  return perms.includes(moduleKey);
}

/**
 * Maps an `/admin/...` route pathname to the CRM module key required to render it.
 */
export function getRequiredModuleForAdminPath(pathname: string): StaffModuleKey | null {
  const path = String(pathname || '').toLowerCase();
  if (path.startsWith('/admin/legal-audit')) return 'legal_audit';
  if (path.startsWith('/admin/packaging')) return 'packaging';
  if (path.startsWith('/admin/matchmaker')) return 'matchmaker';
  if (path.startsWith('/admin/closing')) return 'closing';
  if (path.startsWith('/admin/brokers')) return 'brokers';
  if (path.startsWith('/admin/archive-logs')) return 'archive_logs';
  if (path.startsWith('/admin/test-data')) return 'test_data';
  if (path.startsWith('/admin/pipeline')) return 'pipeline';
  if (path.startsWith('/admin/dashboard')) return 'dashboard';
  if (path.startsWith('/admin/profile')) return 'profile';
  return null;
}

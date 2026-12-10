/**
 * module Access
 *
 * Framework-free client helper; unit tested where behaviour matters.
 *
 * Keep behaviour changes covered by the matching *.test.js file; the README
 * describes how the client, server and shared modules fit together.
 */
export {
  MODULE_ACCESS_ROLES,
  MODULE_NAV_ITEMS,
  OVERRIDE_ROLES,
  hasModuleAccess,
  hasRoleWorkspaceAccess,
  normalizeRoles
} from '../../../shared/moduleAccess.js';

import type { Role } from '@nat/contracts/enums';

/** What each role may do (ARCHITECTURE.md 4.3). A `staff` role can be added here later. */
const ROLE_PERMISSIONS = {
  customer: ['account:manage_own'],
  admin: ['admin:access'],
} as const satisfies Record<Role, readonly string[]>;

export type Permission = (typeof ROLE_PERMISSIONS)[Role][number];

export const can = (role: Role, permission: Permission): boolean =>
  (ROLE_PERMISSIONS[role] as readonly Permission[]).includes(permission);

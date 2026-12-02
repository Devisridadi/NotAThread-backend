/** Database rows to the shapes that cross the API. Hashes and counters never leave. */
import type { Address, User } from '@nat/contracts/entities';
import type { AddressRow, UserRow } from './identity.repository';

export const toUser = (row: UserRow): User => ({
  id: row.id,
  role: row.role,
  name: row.name,
  email: row.email,
  mobileE164: row.mobileE164,
  hasPassword: row.passwordHash !== null,
  hasGoogle: row.googleSub !== null,
  status: row.status,
  createdAt: row.createdAt.toISOString(),
});

export const toAddress = (row: AddressRow): Address => ({
  id: row.id,
  label: row.label,
  recipientName: row.recipientName,
  phoneE164: row.phoneE164,
  line1: row.line1,
  line2: row.line2,
  landmark: row.landmark,
  city: row.city,
  state: row.state,
  pinCode: row.pinCode,
  countryCode: row.countryCode,
  isDefault: row.isDefault,
});

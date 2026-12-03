import { sql } from 'drizzle-orm';
import { boolean, check, index, integer, pgTable, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { citext, createdAt, id, inList, timestamps, timestamptz } from './columns';

const ROLES = ['customer', 'admin'] as const;

export const users = pgTable(
  'users',
  {
    id: id(),
    role: text('role', { enum: ROLES }).notNull(),
    name: text('name').notNull(),
    /** Empty only for a customer the admin added without one. */
    email: citext('email'),
    mobileE164: text('mobile_e164'),
    passwordHash: text('password_hash'),
    googleSub: text('google_sub'),
    status: text('status', { enum: ['active', 'disabled'] }).notNull().default('active'),
    failedLoginCount: integer('failed_login_count').notNull().default(0),
    lockedUntil: timestamptz('locked_until'),
    totpSecretEnc: text('totp_secret_enc'),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('users_email_key').on(t.email),
    uniqueIndex('users_mobile_key').on(t.mobileE164),
    uniqueIndex('users_google_sub_key').on(t.googleSub),
    check('users_role_check', sql`${t.role} in (${inList(ROLES)})`),
    check('users_status_check', sql`${t.status} in ('active', 'disabled')`),
    check('users_name_check', sql`char_length(${t.name}) between 1 and 100`),
    check('users_mobile_check', sql`${t.mobileE164} is null or ${t.mobileE164} ~ '^\\+[1-9][0-9]{7,14}$'`),
    // The admin always signs in somehow. A customer added by the admin has no way in until they set a password.
    check('users_credential_check', sql`${t.role} = 'customer' or (${t.email} is not null and (${t.passwordHash} is not null or ${t.googleSub} is not null))`),
    check('users_failed_count_check', sql`${t.failedLoginCount} >= 0`),
  ],
);

/** The id is the SHA-256 hash of the cookie token. The token itself is never stored. */
export const sessions = pgTable(
  'sessions',
  {
    id: text('id').primaryKey(),
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    role: text('role', { enum: ROLES }).notNull(),
    ...timestamps(),
    lastSeenAt: timestamptz('last_seen_at').notNull(),
    expiresAt: timestamptz('expires_at').notNull(),
    absoluteExpiresAt: timestamptz('absolute_expires_at').notNull(),
    ipHash: text('ip_hash').notNull(),
    userAgent: text('user_agent').notNull(),
    revokedAt: timestamptz('revoked_at'),
  },
  (t) => [
    index('sessions_user_idx').on(t.userId),
    index('sessions_expires_idx').on(t.expiresAt),
    check('sessions_role_check', sql`${t.role} in (${inList(ROLES)})`),
    check('sessions_expiry_check', sql`${t.expiresAt} <= ${t.absoluteExpiresAt}`),
  ],
);

export const passwordResetTokens = pgTable(
  'password_reset_tokens',
  {
    id: id(),
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull(),
    expiresAt: timestamptz('expires_at').notNull(),
    usedAt: timestamptz('used_at'),
    createdAt: createdAt(),
    updatedAt: timestamptz('updated_at').notNull().defaultNow(),
  },
  (t) => [uniqueIndex('password_reset_tokens_hash_key').on(t.tokenHash), index('password_reset_tokens_user_idx').on(t.userId)],
);

export const addresses = pgTable(
  'addresses',
  {
    id: id(),
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    label: text('label').notNull(),
    recipientName: text('recipient_name').notNull(),
    phoneE164: text('phone_e164').notNull(),
    line1: text('line1').notNull(),
    line2: text('line2'),
    landmark: text('landmark'),
    city: text('city').notNull(),
    state: text('state').notNull(),
    pinCode: text('pin_code').notNull(),
    countryCode: text('country_code').notNull().default('IN'),
    isDefault: boolean('is_default').notNull().default(false),
    ...timestamps(),
  },
  (t) => [
    index('addresses_user_idx').on(t.userId),
    uniqueIndex('addresses_one_default_key').on(t.userId).where(sql`${t.isDefault}`),
    check(
      'addresses_pin_check',
      sql`(${t.countryCode} = 'IN' and ${t.pinCode} ~ '^[1-9][0-9]{5}$') or (${t.countryCode} <> 'IN' and ${t.pinCode} ~ '^[A-Z0-9 -]{0,12}$')`,
    ),
    check('addresses_country_check', sql`${t.countryCode} ~ '^[A-Z]{2}$'`),
    check('addresses_phone_check', sql`${t.phoneE164} ~ '^\\+[1-9][0-9]{7,14}$'`),
  ],
);

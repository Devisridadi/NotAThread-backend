/** Accounts, passwords, profile and addresses. The same rules check the form and the request. */
import { z } from 'zod';

export const PASSWORD_MIN_LENGTH = 8;
export const ADMIN_PASSWORD_MIN_LENGTH = 12;
export const PASSWORD_MAX_LENGTH = 128;
export const ADDRESS_LIMIT = 20;

const required = (what: string, max: number) =>
  z
    .string({ error: `Enter ${what}.` })
    .trim()
    .min(1, `Enter ${what}.`)
    .max(max, `Use at most ${max} characters.`);

/** Optional text. An empty value means "none". */
const optional = (max: number) => z.string().trim().max(max, `Use at most ${max} characters.`).nullish();

/** An Indian mobile number, as ten digits or with +91. The result always carries +91. */
export const mobileSchema = z
  .string({ error: 'Enter a 10-digit mobile number.' })
  .transform((value) => value.replace(/[\s-]/g, ''))
  .pipe(z.string().regex(/^(\+91)?[6-9]\d{9}$/, 'Enter a 10-digit mobile number.'))
  .transform((value) => (value.startsWith('+91') ? value : `+91${value}`));

export const emailSchema = z
  .string({ error: 'Enter your email address.' })
  .trim()
  .toLowerCase()
  .pipe(z.email('Enter a valid email address.').max(254, 'That email address is too long.'));

export const newPasswordSchema = z
  .string({ error: 'Enter a password.' })
  .min(PASSWORD_MIN_LENGTH, `Use at least ${PASSWORD_MIN_LENGTH} characters.`)
  .max(PASSWORD_MAX_LENGTH, `Use at most ${PASSWORD_MAX_LENGTH} characters.`);

/** A password being checked: its length rules are not repeated, so they reveal nothing. */
const givenPassword = z
  .string({ error: 'Enter your password.' })
  .min(1, 'Enter your password.')
  .max(PASSWORD_MAX_LENGTH, `Use at most ${PASSWORD_MAX_LENGTH} characters.`);

const nameSchema = required('your name', 100);

export const registerSchema = z.object({
  name: nameSchema,
  email: emailSchema,
  mobile: mobileSchema,
  password: newPasswordSchema,
});

export const loginSchema = z.object({ mobile: mobileSchema, password: givenPassword });

export const adminLoginSchema = z.object({ email: emailSchema, password: givenPassword });

export const adminAccountSchema = z.object({
  name: nameSchema,
  email: emailSchema,
  password: z
    .string()
    .min(ADMIN_PASSWORD_MIN_LENGTH, `Use at least ${ADMIN_PASSWORD_MIN_LENGTH} characters.`)
    .max(PASSWORD_MAX_LENGTH, `Use at most ${PASSWORD_MAX_LENGTH} characters.`),
});

export const forgotPasswordSchema = z.object({ email: emailSchema });

export const resetPasswordSchema = z.object({
  token: z.string({ error: 'The reset link is incomplete.' }).regex(/^[\w-]{20,200}$/, 'The reset link is incomplete.'),
  password: newPasswordSchema,
});

export const changePasswordSchema = z.object({ currentPassword: givenPassword, newPassword: newPasswordSchema });

export const linkGoogleSchema = z.object({ password: givenPassword });

export const profileSchema = z
  .object({ name: nameSchema.optional(), email: emailSchema.optional(), mobile: mobileSchema.optional() })
  .refine((value) => Object.values(value).some((field) => field !== undefined), 'Nothing to change.');

const addressFields = z.object({
  label: required('a label', 40),
  recipientName: required('the recipient name', 100),
  phone: mobileSchema,
  line1: required('the flat, house or building', 120),
  line2: optional(120),
  landmark: optional(120),
  city: required('the city', 60),
  state: required('the state', 60),
  pinCode: z
    .string({ error: 'Enter a 6-digit PIN code.' })
    .trim()
    .regex(/^[1-9]\d{5}$/, 'Enter a 6-digit PIN code.'),
  isDefault: z.boolean().optional(),
});

export const addressSchema = addressFields;
/** A change to an address: only the fields sent are changed. */
export const addressUpdateSchema = addressFields
  .partial()
  .refine((value) => Object.values(value).some((field) => field !== undefined), 'Nothing to change.');

export type RegisterRequest = z.input<typeof registerSchema>;
export type LoginRequest = z.input<typeof loginSchema>;
export type AdminLoginRequest = z.input<typeof adminLoginSchema>;
export type ForgotPasswordRequest = z.input<typeof forgotPasswordSchema>;
export type ResetPasswordRequest = z.input<typeof resetPasswordSchema>;
export type ChangePasswordRequest = z.input<typeof changePasswordSchema>;
export type LinkGoogleRequest = z.input<typeof linkGoogleSchema>;
export type ProfileRequest = z.input<typeof profileSchema>;
export type AddressRequest = z.input<typeof addressSchema>;
export type AddressUpdateRequest = z.input<typeof addressUpdateSchema>;

/** Accounts, passwords, profile and addresses. The same rules check the form and the request. */
import { z } from 'zod';
import { HOME_COUNTRY, isCountryCode } from '../countries';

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

const MOBILE_MESSAGE = 'Enter a mobile number with its country code. An Indian number has 10 digits.';

/**
 * A mobile number from anywhere: `+` and the country code, then the number. Ten digits without a `+`
 * are an Indian number. The result always carries the country code.
 */
export const mobileSchema = z
  .string({ error: MOBILE_MESSAGE })
  .transform((value) => value.replace(/[\s().-]/g, ''))
  .transform((value) => (/^[6-9]\d{9}$/.test(value) ? `+91${value}` : value))
  .pipe(
    z
      .string()
      .regex(/^\+[1-9]\d{7,14}$/, MOBILE_MESSAGE)
      .refine((value) => !value.startsWith('+91') || /^\+91[6-9]\d{9}$/.test(value), 'Enter a 10-digit Indian mobile number.'),
  );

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
  countryCode: z.string({ error: 'Choose a country.' }).refine(isCountryCode, 'Choose a country.'),
  /** Many countries have no states. India needs one. */
  state: z.string().trim().max(60, 'Use at most 60 characters.'),
  /** The PIN code in India; elsewhere the postal code, which some countries do not have. */
  pinCode: z
    .string()
    .trim()
    .toUpperCase()
    .max(12, 'Use at most 12 characters.')
    .regex(/^[A-Z0-9 -]*$/, 'Use letters, numbers, spaces or hyphens.'),
  isDefault: z.boolean().optional(),
});

/** What India asks of an address. Used for new addresses and for the result of a change. */
export function addressProblems(address: { countryCode: string; state: string; pinCode: string }): { field: 'state' | 'pinCode'; message: string }[] {
  if (address.countryCode !== HOME_COUNTRY) return [];
  return [
    ...(address.state ? [] : [{ field: 'state' as const, message: 'Enter the state.' }]),
    ...(/^[1-9]\d{5}$/.test(address.pinCode) ? [] : [{ field: 'pinCode' as const, message: 'Enter a 6-digit PIN code.' }]),
  ];
}

export const addressSchema = addressFields
  .extend({ countryCode: addressFields.shape.countryCode.default(HOME_COUNTRY), state: addressFields.shape.state.default(''), pinCode: addressFields.shape.pinCode.default('') })
  .superRefine((value, context) => {
    for (const problem of addressProblems(value)) context.addIssue({ code: 'custom', path: [problem.field], message: problem.message });
  });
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

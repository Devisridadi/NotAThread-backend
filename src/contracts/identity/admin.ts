/** The admin's view of customer accounts. Accounts are never deleted. */
import { z } from 'zod';
import type { Address, IsoDateTime, User } from '../entities';

export interface AdminCustomer extends User {
  addresses: Address[];
  lastSeenAt: IsoDateTime | null;
}

export const customerQuerySchema = z.object({
  q: z.string().trim().max(100).optional().transform((value) => value || undefined),
  page: z.string().regex(/^\d+$/).transform(Number).pipe(z.number().int().min(1).max(10_000)).default(1),
  pageSize: z.string().regex(/^\d+$/).transform(Number).pipe(z.number().int().min(1).max(200)).default(100),
});

const reason = z.string({ error: 'Write a reason of at least 5 characters.' }).trim().min(5, 'Write a reason of at least 5 characters.').max(300);

export const customerStatusSchema = z.object({ status: z.enum(['active', 'disabled']), reason });
export const customerResetSchema = z.object({ reason });

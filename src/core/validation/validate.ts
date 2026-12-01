import type { z } from 'zod';
import { invalid } from '../errors/app-error';

/** Checks input with a contracts schema. Unknown fields are dropped, so they can never be saved. */
export function validate<T extends z.ZodType>(schema: T, input: unknown): z.output<T> {
  const result = schema.safeParse(input ?? {});
  if (result.success) return result.data;
  const details = result.error.issues.map((issue) => ({ field: issue.path.join('.') || 'form', issue: issue.message }));
  throw invalid('Check the highlighted details and try again.', details);
}

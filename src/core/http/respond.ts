import type { SuccessEnvelope } from '@nat/contracts/envelope';
import type { Response } from 'express';

/** The success envelope (ARCHITECTURE.md 0.8). */
export function sendData<T>(res: Response, data: T, status = 200): void {
  const body: SuccessEnvelope<T> = { data, meta: { requestId: res.locals.requestId as string } };
  res.status(status).json(body);
}

/** A page of a list, with the counts (ARCHITECTURE.md 0.8). */
export function sendList<T>(res: Response, { items, total }: { items: T[]; total: number }, page: number, pageSize: number): void {
  res.json({
    data: items,
    meta: { requestId: res.locals.requestId as string, pagination: { page, pageSize, totalItems: total, totalPages: Math.max(1, Math.ceil(total / pageSize)) } },
  });
}

export function sendNothing(res: Response): void {
  res.status(204).end();
}

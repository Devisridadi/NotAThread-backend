import type { SuccessEnvelope } from '@nat/contracts/envelope';
import type { Response } from 'express';

/** The success envelope (ARCHITECTURE.md 0.8). */
export function sendData<T>(res: Response, data: T, status = 200): void {
  const body: SuccessEnvelope<T> = { data, meta: { requestId: res.locals.requestId as string } };
  res.status(status).json(body);
}

export function sendNothing(res: Response): void {
  res.status(204).end();
}

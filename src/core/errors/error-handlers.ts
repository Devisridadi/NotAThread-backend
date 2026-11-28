import type { ErrorCode, ErrorEnvelope } from '@nat/contracts/errors';
import type { ErrorRequestHandler, RequestHandler, Response } from 'express';

function send(res: Response, status: number, code: ErrorCode, message: string): void {
  const body: ErrorEnvelope = { error: { code, message, requestId: res.locals.requestId as string } };
  res.status(status).json(body);
}

export const notFoundHandler: RequestHandler = (_req, res) => {
  send(res, 404, 'NOT_FOUND', 'Resource not found.');
};

export const errorHandler: ErrorRequestHandler = (error, _req, res, next) => {
  if (res.headersSent) {
    next(error);
    return;
  }
  const status = (error as { status?: number }).status;
  if (status && status >= 400 && status < 500) {
    send(res, status, 'VALIDATION_ERROR', 'The request could not be processed.');
    return;
  }
  // Message only: request data must never reach the logs. Replaced by core/logger later.
  console.error(res.locals.requestId, error instanceof Error ? error.message : 'Unknown error');
  send(res, 500, 'INTERNAL_ERROR', 'Something went wrong.');
};

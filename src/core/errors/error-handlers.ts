import type { ErrorEnvelope } from '@nat/contracts/errors';
import type { ErrorRequestHandler, RequestHandler, Response } from 'express';
import { describeError, type Logger } from '../logger/logger';
import { AppError, notFound } from './app-error';

function send(res: Response, error: AppError): void {
  if (error.retryAfterSeconds) res.set('Retry-After', String(error.retryAfterSeconds));
  const body: ErrorEnvelope = {
    error: {
      code: error.code,
      message: error.message,
      ...(error.details ? { details: error.details } : {}),
      requestId: res.locals.requestId as string,
    },
  };
  res.status(error.status).json(body);
}

export const notFoundHandler: RequestHandler = (_req, res) => {
  send(res, notFound());
};

export function errorHandler(logger: Logger): ErrorRequestHandler {
  return (error, _req, res, next) => {
    if (res.headersSent) {
      next(error);
      return;
    }
    if (error instanceof AppError) {
      send(res, error);
      return;
    }
    // Express's own request problems, such as malformed JSON or a body that is too large.
    const status = (error as { status?: number }).status;
    if (status && status >= 400 && status < 500) {
      const message = status === 413 ? 'The request is too large.' : 'The request could not be read.';
      send(res, new AppError(status, 'VALIDATION_ERROR', message));
      return;
    }
    logger.error({ requestId: res.locals.requestId, error: describeError(error) }, 'request failed');
    send(res, new AppError(500, 'INTERNAL_ERROR', 'Something went wrong.'));
  };
}

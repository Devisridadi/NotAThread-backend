import { parseCookie } from 'cookie';
import type { Request } from 'express';

export function readCookie(req: Request, name: string): string | undefined {
  return parseCookie(req.headers.cookie ?? '')[name];
}

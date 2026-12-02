import { presignSchema } from '@nat/contracts/files';
import express, { type Request, type RequestHandler, type Response, type Router } from 'express';
import type { Auth } from '../../core/auth/auth';
import { notFound } from '../../core/errors/app-error';
import { sendData } from '../../core/http/respond';
import type { LocalStorage } from '../../core/storage/local-storage';
import { validate } from '../../core/validation/validate';
import type { FilesService, Who } from './files.service';

const TYPES: Record<string, string> = { webp: 'image/webp', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png' };

export type FilesController = ReturnType<typeof createFilesController>;

export function createFilesController(auth: Auth, files: FilesService) {
  const who = (res: Response): Who => {
    const principal = auth.current(res);
    return { userId: principal.userId, role: principal.role };
  };
  const param = (req: Request) => String(req.params.id ?? '');

  return {
    presign: (async (req, res) => sendData(res, await files.presign(validate(presignSchema, req.body), who(res)), 201)) satisfies RequestHandler,
    confirm: (async (req, res) => sendData(res, await files.confirm(param(req), who(res)))) satisfies RequestHandler,
    status: (async (req, res) => sendData(res, await files.status(param(req), who(res)))) satisfies RequestHandler,
    privateUrl: (async (req, res) => sendData(res, await files.privateUrl(param(req), who(res)))) satisfies RequestHandler,
  };
}

/** Routes used only with the local storage: the signed upload and download addresses, and public pictures. */
export function localFileRoutes(storage: LocalStorage, maxBytes: number): { uploads: Router; reads: (publicLimit: RequestHandler) => Router } {
  const uploads = express.Router();
  uploads.put(
    '/files/local-upload/:token',
    express.raw({ type: () => true, limit: maxBytes }),
    (async (req, res) => {
      const body = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      const result = await storage.acceptUpload(String(req.params.token ?? ''), req.get('content-type') ?? '', body);
      if (result === 'invalid') throw notFound('This upload address has expired.');
      if (result === 'mismatch') {
        res.status(400).json({ error: { code: 'UPLOAD_REJECTED', message: 'The file does not match what was asked for.', requestId: res.locals.requestId } });
        return;
      }
      res.status(200).end();
    }) satisfies RequestHandler,
  );

  const reads = (publicLimit: RequestHandler) => {
    const router = express.Router();
    router.get('/files/local-download/:token', (async (req, res) => {
      const found = await storage.openDownload(String(req.params.token ?? ''));
      if (!found) throw notFound('This address has expired.');
      const extension = found.key.split('.').pop() ?? '';
      res
        .set({
          'Content-Type': extension === 'pdf' ? 'application/pdf' : 'image/webp',
          'Cache-Control': 'private, no-store',
          ...(extension === 'pdf' ? { 'Content-Disposition': 'attachment; filename="receipt.pdf"' } : {}),
        })
        .send(found.body);
    }) satisfies RequestHandler);

    router.get('/assets/*key', publicLimit, (async (req, res) => {
    const parts = (req.params.key as unknown as string[]) ?? [];
    const key = parts.join('/');
    let body: Buffer | null = null;
    try {
      body = await storage.readPublic(key);
    } catch {
      throw notFound();
    }
    if (!body) throw notFound();
    res
      .set({
        'Content-Type': TYPES[key.split('.').pop() ?? ''] ?? 'application/octet-stream',
        'Cache-Control': 'public, max-age=31536000, immutable',
        'Cross-Origin-Resource-Policy': 'same-site',
      })
      .send(body);
  }) satisfies RequestHandler);
    return router;
  };
  return { uploads, reads };
}

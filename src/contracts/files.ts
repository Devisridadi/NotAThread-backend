/** Direct uploads: ask for a signed address, send the file there, confirm, then wait until it is ready. */
import { z } from 'zod';
import type { Uuid } from './entities';

export const UPLOAD_MAX_BYTES = 5 * 1024 * 1024;
export const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;
/** What a picture is for. The shop's pictures are public; what customers send stays private (D9). */
export const PUBLIC_PURPOSES = ['product', 'collection', 'content'] as const;
export const PRIVATE_PURPOSES = ['request', 'review'] as const;

export const presignSchema = z.object({
  purpose: z.enum([...PUBLIC_PURPOSES, ...PRIVATE_PURPOSES]),
  mimeType: z.enum(IMAGE_TYPES, { error: 'Use a JPG, PNG or WebP picture.' }),
  sizeBytes: z
    .number({ error: 'The file size is missing.' })
    .int()
    .min(1, 'The file is empty.')
    .max(UPLOAD_MAX_BYTES, 'Each picture can be at most 5 MB.'),
  alt: z.string().trim().max(200).nullish().transform((value) => value || null),
});
export type PresignInput = z.output<typeof presignSchema>;

export interface PresignResponse {
  fileId: Uuid;
  uploadUrl: string;
  method: 'PUT';
  /** Send exactly these headers with the file. */
  headers: Record<string, string>;
  expiresAt: string;
}

export type FileState = 'pending' | 'ready' | 'rejected';

export interface FileStatus {
  id: Uuid;
  status: FileState;
  /** Address of the picture, once it is ready (public pictures only). */
  url: string | null;
  thumbUrl: string | null;
  width: number | null;
  height: number | null;
}

export interface PrivateFileUrl {
  url: string;
  expiresAt: string;
}

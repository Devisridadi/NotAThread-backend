import type { FileRef } from '@nat/contracts/entities';
import type { FileRow } from './files.repository';

/** The address of a public picture: the CDN when one is set, otherwise the API's own `assets` path. */
export const publicUrl = (baseUrl: string, objectKey: string, variant?: string) => {
  const key = variant ? `${variant}/${objectKey}` : objectKey;
  return `${baseUrl.replace(/\/$/, '')}/${key.split('/').map(encodeURIComponent).join('/')}`;
};

export const toFileRef = (row: FileRow, baseUrl: string): FileRef => ({
  id: row.id,
  url: publicUrl(baseUrl, row.objectKey),
  mimeType: row.mimeType,
  width: row.width,
  height: row.height,
  alt: row.alt,
});

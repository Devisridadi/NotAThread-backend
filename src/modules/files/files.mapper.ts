import type { FileRef } from '@nat/contracts/entities';
import type { FileRow } from './files.repository';

/** The address of a public picture: the CDN when one is set, otherwise the API's own `assets` path. */
export const publicUrl = (baseUrl: string, objectKey: string) =>
  `${baseUrl.replace(/\/$/, '')}/${objectKey.split('/').map(encodeURIComponent).join('/')}`;

interface Variants {
  thumb?: { key: string };
  medium?: { key: string };
  transparent?: boolean;
}

export const toFileRef = (row: FileRow, baseUrl: string): FileRef => {
  const variants = row.variants as Variants;
  return {
    id: row.id,
    url: publicUrl(baseUrl, row.objectKey),
    mimeType: row.mimeType,
    width: row.width,
    height: row.height,
    alt: row.alt,
    ...(variants.transparent ? { transparent: true } : {}),
    ...(variants.thumb ? { thumbUrl: publicUrl(baseUrl, variants.thumb.key) } : {}),
    ...(variants.medium ? { mediumUrl: publicUrl(baseUrl, variants.medium.key) } : {}),
  };
};

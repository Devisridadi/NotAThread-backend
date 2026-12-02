/** Reads a picture by its bytes, drops its metadata and makes the three sizes. */
import sharp from 'sharp';

/** What sharp reports for each allowed type. */
export const FORMAT_MIME: Record<string, string> = { jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };
const MAX_PIXELS = 40_000_000;
const SIZES = { main: 1600, medium: 800, thumb: 320 } as const;

export type Encoded =
  | { ok: true; format: string; main: Buffer; medium: Buffer; thumb: Buffer; width: number; height: number; transparent: boolean }
  | { ok: false; reason: string };

export async function encodeImage(original: Buffer): Promise<Encoded> {
  try {
    const meta = await sharp(original, { failOn: 'error', limitInputPixels: MAX_PIXELS }).metadata();
    const format = meta.format ?? '';
    if (!FORMAT_MIME[format]) return { ok: false, reason: 'not a JPG, PNG or WebP picture' };
    const encode = (size: number, quality: number) =>
      // `rotate()` applies the camera's orientation; no `withMetadata`, so everything else is dropped.
      sharp(original, { failOn: 'error', limitInputPixels: MAX_PIXELS })
        .rotate()
        .resize({ width: size, height: size, fit: 'inside', withoutEnlargement: true })
        .webp({ quality })
        .toBuffer({ resolveWithObject: true });
    const [big, mid, small] = await Promise.all([encode(SIZES.main, 82), encode(SIZES.medium, 80), encode(SIZES.thumb, 78)]);
    // A cut-out (a piece on a transparent background) is shown whole; a photograph may be cropped.
    const transparent = Boolean(meta.hasAlpha) && !(await sharp(original, { limitInputPixels: MAX_PIXELS }).stats()).isOpaque;
    return { ok: true, format, transparent, main: big.data, medium: mid.data, thumb: small.data, width: big.info.width, height: big.info.height };
  } catch {
    return { ok: false, reason: 'the picture could not be read' };
  }
}

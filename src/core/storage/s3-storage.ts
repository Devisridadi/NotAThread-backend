import { DeleteObjectCommand, GetObjectCommand, ListObjectsV2Command, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { assertSafeKey, type Bucket, type Storage } from './storage';

export interface S3Settings {
  endpoint: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  buckets: Record<Bucket, string>;
  /** Path-style addresses, for a stand-in server or MinIO. Cloudflare R2 does not need it. */
  forcePathStyle?: boolean;
}

/** Cloudflare R2 (or any S3-compatible store). Files are sent by the browser straight to the signed address. */
export function createS3Storage(settings: S3Settings): Storage {
  const client = new S3Client({
    endpoint: settings.endpoint,
    region: settings.region,
    forcePathStyle: settings.forcePathStyle ?? false,
    credentials: { accessKeyId: settings.accessKeyId, secretAccessKey: settings.secretAccessKey },
    // R2 does not accept the newer checksum headers the SDK adds by default.
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
  });
  const Bucket = (bucket: Bucket) => settings.buckets[bucket];

  return {
    async signUpload({ bucket, key, contentType, sizeBytes, expiresSeconds }) {
      assertSafeKey(key);
      const command = new PutObjectCommand({ Bucket: Bucket(bucket), Key: key, ContentType: contentType, ContentLength: sizeBytes });
      const url = await getSignedUrl(client, command, {
        expiresIn: expiresSeconds,
        // The type and size are part of the signature: another type or size is refused by the store.
        signableHeaders: new Set(['content-type', 'content-length']),
      });
      return {
        url,
        method: 'PUT',
        headers: { 'Content-Type': contentType },
        expiresAt: new Date(Date.now() + expiresSeconds * 1000).toISOString(),
      };
    },
    async signDownload({ bucket, key, expiresSeconds }) {
      assertSafeKey(key);
      return getSignedUrl(client, new GetObjectCommand({ Bucket: Bucket(bucket), Key: key }), { expiresIn: expiresSeconds });
    },
    async read(bucket, key) {
      assertSafeKey(key);
      try {
        const response = await client.send(new GetObjectCommand({ Bucket: Bucket(bucket), Key: key }));
        return Buffer.from(await response.Body!.transformToByteArray());
      } catch (error) {
        const { name, $metadata } = error as { name?: string; $metadata?: { httpStatusCode?: number } };
        if (name === 'NoSuchKey' || $metadata?.httpStatusCode === 404) return null;
        throw error;
      }
    },
    async write(bucket, key, body, contentType) {
      assertSafeKey(key);
      await client.send(
        new PutObjectCommand({
          Bucket: Bucket(bucket),
          Key: key,
          Body: body,
          ContentType: contentType,
          CacheControl: bucket === 'public' ? 'public, max-age=31536000, immutable' : 'private, no-store',
        }),
      );
    },
    async remove(bucket, key) {
      assertSafeKey(key);
      await client.send(new DeleteObjectCommand({ Bucket: Bucket(bucket), Key: key }));
    },
    async list(bucket, prefix) {
      const keys: string[] = [];
      let next: string | undefined;
      do {
        const page = await client.send(new ListObjectsV2Command({ Bucket: Bucket(bucket), Prefix: prefix, ContinuationToken: next }));
        for (const item of page.Contents ?? []) if (item.Key) keys.push(item.Key);
        next = page.IsTruncated ? page.NextContinuationToken : undefined;
      } while (next);
      return keys.sort();
    },
  };
}

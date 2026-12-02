# Setting up Cloudflare R2 for pictures

Do this only when you are ready to host. Locally nothing here is needed: pictures are kept in
`backend\.local\storage` (`STORAGE_DRIVER=local`). The app has an R2 adapter that behaves the same way; it
is tested against a stand-in server, **not** against a real R2 account (none was set up).

## What you need

Two buckets:

| Bucket | For | Public? |
|---|---|---|
| `nat-public` (any name) | product, collection and content pictures | Yes, through a custom domain or the `r2.dev` address |
| `nat-private` (any name) | pictures customers send with requests and reviews (later work) | **No**, never public |

## Steps

1. Create a Cloudflare account and open **R2 Object Storage**. (This may need a payment method; the free
   allowance is large. You do this yourself.)
2. Create the two buckets above.
3. **Public bucket → Settings → Public access:** connect a custom domain such as `images.your-domain`
   (recommended) or turn on the `r2.dev` address for testing. Note the address: it is `PUBLIC_ASSET_BASE_URL`.
   Pictures are named `products/<id>.webp`, so the full address is `<that address>/products/<id>.webp`.
4. **CORS** on **both** buckets, so the admin and the web app can send files straight to R2. Bucket →
   Settings → CORS policy:

   ```json
   [
     {
       "AllowedOrigins": ["https://admin.your-domain", "https://www.your-domain"],
       "AllowedMethods": ["PUT"],
       "AllowedHeaders": ["content-type", "content-length"],
       "MaxAgeSeconds": 600
     }
   ]
   ```

   While testing locally you may add `http://localhost:3000` and `http://localhost:3002`.
5. **R2 → Manage API tokens → Create API token:** permission *Object Read & Write*, limited to these two
   buckets. Copy the **Access Key ID**, the **Secret Access Key** and the account's S3 address
   (`https://<account-id>.r2.cloudflarestorage.com`). The secret is shown once.
6. Put the settings in the backend's environment (never in a file you commit):

   ```text
   STORAGE_DRIVER=r2
   S3_ENDPOINT=https://<account-id>.r2.cloudflarestorage.com
   S3_REGION=auto
   S3_ACCESS_KEY_ID=...
   S3_SECRET_ACCESS_KEY=...
   S3_BUCKET_PUBLIC=nat-public
   S3_BUCKET_PRIVATE=nat-private
   PUBLIC_ASSET_BASE_URL=https://images.your-domain
   ```

   The API refuses to start with `STORAGE_DRIVER=r2` if any S3 setting is missing.
7. In `web`, set `NEXT_PUBLIC_ASSET_BASE_URL` to the same address as `PUBLIC_ASSET_BASE_URL` (in
   `.env.local`, or in Vercel's settings), so the site may show pictures from it. The admin editor shows
   pictures with plain `<img>` tags and needs nothing.
8. Upload one picture in the admin (Products → a product → Add photos). If it stays "uploading", check:
   the worker is running, the CORS policy lists your admin address, and the token can write to the bucket.

## Moving existing pictures

Pictures made locally are not copied to R2. Re-upload them in the admin, or copy the folders
`backend\.local\storage\public` and `...\private` into the buckets with the same paths (the database keeps
the paths, not the addresses).

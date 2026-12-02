# Going live

Work from top to bottom. Nothing here has been done for you: no account was created, nothing was bought or
deployed. `npm run launch:check` (with the production settings) shows what a program can verify.

## 1. Accounts and domain

- [ ] Domain bought. Plan: `www.your-domain` (website), `admin.your-domain`, `images.your-domain`.
- [ ] Vercel (website and admin), Railway (API, worker, PostgreSQL 17), Cloudflare R2, an email service
      (Brevo or Amazon SES). Check each plan's current price, limits and commercial-use terms: free plans
      may not allow a shop, and the API and worker must not sleep.

## 2. Files and email

- [ ] R2: two buckets and CORS, as in `r2-setup.md`. The private bucket also receives the backups.
- [ ] Email service: verify your domain (SPF, DKIM, DMARC) and get the SMTP details.

## 3. Backend on Railway (first)

- [ ] PostgreSQL 17. Create the app role (not the owner), for example in the Railway SQL console:
      `CREATE ROLE nat_app LOGIN PASSWORD '<long random>'; GRANT CONNECT ON DATABASE railway TO nat_app;`
- [ ] Two services from the `backend` repository, both built with its `Dockerfile`:
      **api** (default command, health check path `/api/v1/ready`) and **worker** (start command
      `npm run start:worker`, never sleeping).
- [ ] Pre-deploy command on **api**: `npm run db:migrate`.
- [ ] Variables on both (names in `ARCHITECTURE.md` 0.10):

```text
NODE_ENV=production
APP_BASE_URL=https://www.your-domain
ADMIN_BASE_URL=https://admin.your-domain
TRUST_PROXY=2            # check it, see step 6
DATABASE_URL=            # the nat_app role
DATABASE_MIGRATION_URL=  # the owner role (api service only)
SESSION_SECRET=          # new, random, 32+ characters
CSRF_SECRET=             # new, random, 32+ characters
SMTP_HOST= SMTP_PORT=587 SMTP_SECURE=false SMTP_USER= SMTP_PASS=
EMAIL_FROM=Not a Thread <orders@your-domain>
ADMIN_NOTIFY_EMAIL=
STORAGE_DRIVER=r2
S3_ENDPOINT= S3_REGION=auto S3_ACCESS_KEY_ID= S3_SECRET_ACCESS_KEY=
S3_BUCKET_PUBLIC=nat-public S3_BUCKET_PRIVATE=nat-private
PUBLIC_ASSET_BASE_URL=https://images.your-domain
WEB_REVALIDATE_URL=https://www.your-domain/api/revalidate
REVALIDATE_SECRET=       # new, random, 32+ characters, the same on the website
GOOGLE_CLIENT_ID= GOOGLE_CLIENT_SECRET=     # optional, README "Google sign-in"
```

## 4. Website and admin on Vercel

- [ ] Project from `web`: `API_INTERNAL_URL` (the api service's https address), `NEXT_PUBLIC_SITE_URL`,
      `NEXT_PUBLIC_ASSET_BASE_URL`, `REVALIDATE_SECRET`, and `ALLOW_INDEXING=false` for now.
- [ ] Project from `admin`: `API_INTERNAL_URL`.
- [ ] Domains connected, HTTPS working.

## 5. Real content

- [ ] `npm run admin:create` against production, with your real email and a new long password.
- [ ] Never run `db:seed` on production. If you did, `npm run db:seed -- --remove`.
- [ ] Admin: real products with your own photos, prices and stock; local PIN codes and charges; offers.
- [ ] Admin, Settings: business email, phone or WhatsApp, Instagram, alert address, **how to pay you**.
- [ ] Admin, Content: your words, pictures and picks. Replace any placeholder studio art you do not want.
- [ ] Read the Privacy and Terms pages yourself; have a lawyer or accountant confirm the points below.

## 6. Checks on the live site

- [ ] `npm run launch:check` shows nothing marked STOP (run `npm run db:backup` once first).
- [ ] `TRUST_PROXY`: sign in with a wrong password five times from your phone on mobile data; you are
      limited, while a computer on another connection can still try. If both are limited, change the number.
- [ ] One real test order end to end: register, order, receive the email, record a payment, move it to
      Delivered, download the receipt, write and approve a review. Send a custom request with a photo.
      Send a contact message. Password reset by email. Then cancel or close what you made.
- [ ] `npm run db:drill` against production data (`backups.md`), and record it.
- [ ] Uptime alerts (for example UptimeRobot) on the website, the admin and `/api/v1/ready`.
- [ ] Look at the pages on a real phone.

## 7. Open to the public

- [ ] `ALLOW_INDEXING=true` on the website, redeploy, then submit `/sitemap.xml` to Google Search Console.

## Decisions to confirm with a professional

- **GST and invoices:** whether you must register, and what an invoice must show. The shop issues plain
  receipts only.
- **Consumer e-commerce rules (India):** the site may need your legal business name, postal address and a
  named grievance officer with contact details and response times. None of these were invented; add them to
  the Terms page once you know them.
- **Data protection (DPDP Act):** the privacy text, the 18+ rule and the retention periods.
- **Terms text** added beyond your answers: wrong-price cancellation, import duties paid by the customer,
  dates as estimates, liability limited to the order amount, Visakhapatnam courts.

## If a release goes wrong

Redeploy the previous build on Railway or Vercel. Migrations only go forward and are written so the
previous version keeps working. To bring data back, see `backups.md`.

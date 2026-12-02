# Backups and restoring

## What is backed up

| What | How | Kept |
|---|---|---|
| The database (accounts, products, orders, payments, content, settings, queued jobs) | The worker, every night at 2:00 India time (`db.backup`) | 30 daily and 12 monthly copies in the private file store, under `backups/` |
| Pictures and receipts | Already in the file store (R2). Copy them off it regularly, see below | as long as you keep the copy |
| Secrets (`.env`, or the host's variables) | Not backed up by the app. Keep them in a password manager | |

The nightly copy sits in the same store as the pictures. If that account is lost, so is the copy: once a
week, make a full copy on your own computer or drive. If a night's backup fails, the shop's alert address
gets an email.

Backups hold personal data. Keep the private bucket private and your own copies on an encrypted disk, and
delete your own copies after 12 months (the privacy policy says so).

## Commands (in `backend`)

```powershell
npm run db:backup                               # back up now
npm run db:backup -- --folder D:\nat-backup\2026-12-07    # and copy the dump and every file to a folder
npm run db:drill                                # back up, restore into a scratch database, compare
```

The worker and these commands need `pg_dump` 17. On this computer the portable copy is found by itself;
in the Docker image it is installed. Elsewhere set `PG_BIN_DIR`. `BACKUP_ENABLED=false` turns the nightly
job off.

To run them against the live shop from your computer, use an env file with the production settings (never
commit it): `npx tsx --env-file=.env.production scripts/backup.ts --folder D:\nat-backup`.

## Restoring

A backup is only restored into an **empty** database, so nothing is overwritten by mistake.

1. Create a new empty PostgreSQL 17 database with an owner role, and the app role named in `DATABASE_URL`.
2. Stop the worker (so nothing is sent or changed meanwhile).
3. Restore:

   ```powershell
   $env:RESTORE_DATABASE_URL = 'postgres://owner:password@host:5432/new_database'
   npm run db:restore -- --from latest
   # or a copy on this computer, putting the files back too:
   npm run db:restore -- --from D:\nat-backup\2026-12-07\database.dump --files D:\nat-backup\2026-12-07\files
   ```

4. Point `DATABASE_URL` and `DATABASE_MIGRATION_URL` at the new database, start the API and the worker,
   open `/api/v1/ready`, sign in to the admin and check the latest orders and a customer photo.

Afterwards:

- Anything done after the backup was made is gone: compare with your payment records and emails.
- Emails that were waiting at the time of the backup may be sent again.
- Accounts closed after that backup come back: close them again (docs/privacy-requests.md).
- If you restored because someone got in, also change `SESSION_SECRET` (signs everyone out),
  `CSRF_SECRET` and the database, storage and email passwords.

## Restore drill

Run `npm run db:drill` before launch and then every three months, and write the result here. Away from this
computer, give `RESTORE_DATABASE_URL` an empty database and remove it afterwards.

| Date | Where | Result |
|---|---|---|
| 3 December 2026 | this computer, development data | passed: 46 tables, 2,419 rows, 5 s; 32 ready files all present. A full folder copy (157 files) was also restored into an empty database |
| | production | **to do after deployment** |

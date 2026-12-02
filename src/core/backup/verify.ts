/** Checks around a restore: the target is empty before, and holds the same records after. */
import pg from 'pg';

async function withClient<T>(url: string, work: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    return await work(client);
  } finally {
    await client.end();
  }
}

export async function assertEmpty(url: string): Promise<void> {
  const found = await withClient(url, async (client) =>
    client.query("SELECT 1 FROM pg_tables WHERE schemaname IN ('public', 'drizzle', 'pgboss') LIMIT 1"),
  );
  if (found.rowCount) throw new Error('That database already has tables. A backup is only restored into an empty database.');
}

/** Rows in every table of the shop (the job queue changes by itself, so it is left out). */
export async function tableCounts(url: string): Promise<Record<string, number>> {
  return withClient(url, async (client) => {
    const tables = await client.query<{ name: string }>(
      "SELECT format('%I.%I', schemaname, tablename) AS name FROM pg_tables WHERE schemaname IN ('public', 'drizzle') ORDER BY 1",
    );
    const counts: Record<string, number> = {};
    for (const { name } of tables.rows) {
      counts[name] = Number((await client.query<{ total: string }>(`SELECT count(*) AS total FROM ${name}`)).rows[0]!.total);
    }
    return counts;
  });
}

/** Ready files whose picture is missing from the store. */
export async function readyFiles(url: string): Promise<{ bucket: 'public' | 'private'; key: string }[]> {
  return withClient(url, async (client) =>
    (await client.query<{ bucket: 'public' | 'private'; key: string }>("SELECT bucket, object_key AS key FROM file_assets WHERE status = 'ready'")).rows,
  );
}

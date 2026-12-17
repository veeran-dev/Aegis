import 'dotenv/config';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Pool } from 'pg';

// Applies migrations/*.sql in name order and records each in schema_migrations.
// Every migration is idempotent (IF NOT EXISTS), so databases that were
// migrated by hand before this runner existed are safe to run it against.
//
//   npm run migrate

const MIGRATIONS_DIR = join(__dirname, '..', 'migrations');

async function main(): Promise<void> {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) throw new Error('DATABASE_URL is not configured');

  const pool = new Pool({ connectionString, max: 1 });
  try {
    await pool.query(
      `CREATE TABLE IF NOT EXISTS schema_migrations (
         name TEXT PRIMARY KEY,
         applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
       )`,
    );
    const applied = new Set(
      (
        await pool.query<{ name: string }>('SELECT name FROM schema_migrations')
      ).rows.map((row) => row.name),
    );
    const files = (await readdir(MIGRATIONS_DIR))
      .filter((name) => name.endsWith('.sql'))
      .sort();

    for (const name of files) {
      if (applied.has(name)) continue;
      const sql = await readFile(join(MIGRATIONS_DIR, name), 'utf8');
      await pool.query(sql);
      await pool.query('INSERT INTO schema_migrations (name) VALUES ($1)', [
        name,
      ]);
      process.stdout.write(`applied ${name}\n`);
    }
    process.stdout.write('migrations up to date\n');
  } finally {
    await pool.end();
  }
}

main().catch((error: unknown) => {
  process.stderr.write(
    `migration failed: ${
      error instanceof Error ? error.message : String(error)
    }\n`,
  );
  process.exit(1);
});

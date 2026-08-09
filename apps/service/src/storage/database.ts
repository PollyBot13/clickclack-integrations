import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { canonicalizeClickClackOrigin } from "../security/origin.ts";

export type IntegrationDatabase = DatabaseSync;

const DEFAULT_MIGRATIONS_URL = new URL("../../../../migrations/", import.meta.url);

export function openIntegrationDatabase(
  filename: string,
  migrationsUrl: URL = DEFAULT_MIGRATIONS_URL,
): IntegrationDatabase {
  const database = new DatabaseSync(filename);
  database.function("canonical_origin", { deterministic: true }, (value) => {
    if (typeof value !== "string") {
      throw new TypeError("canonical_origin requires text");
    }
    return canonicalizeClickClackOrigin(value);
  });
  database.exec("PRAGMA foreign_keys = ON");
  database.exec("PRAGMA busy_timeout = 5000");
  database.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version TEXT PRIMARY KEY,
      applied_at_ms INTEGER NOT NULL
    )
  `);

  const migrations = readdirSync(migrationsUrl)
    .filter((name) => /^\d{4}_[a-z0-9_]+\.sql$/.test(name))
    .sort();
  const applied = database.prepare("SELECT 1 FROM schema_migrations WHERE version = ?");
  const record = database.prepare(
    "INSERT INTO schema_migrations (version, applied_at_ms) VALUES (?, ?)",
  );

  for (const migration of migrations) {
    const sql = readFileSync(join(fileURLToPath(migrationsUrl), migration), "utf8");
    let transactionOpen = false;
    try {
      database.exec("BEGIN IMMEDIATE");
      transactionOpen = true;
      if (applied.get(migration)) {
        database.exec("COMMIT");
        transactionOpen = false;
        continue;
      }
      database.exec(sql);
      record.run(migration, Date.now());
      database.exec("COMMIT");
      transactionOpen = false;
    } catch (error) {
      if (transactionOpen) {
        database.exec("ROLLBACK");
      }
      database.close();
      throw error;
    }
  }

  execWithBusyRetry(database, "PRAGMA journal_mode = WAL", 5000);

  return database;
}

function execWithBusyRetry(database: DatabaseSync, sql: string, timeoutMs: number): void {
  const deadline = Date.now() + timeoutMs;
  const wait = new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT));
  while (true) {
    try {
      database.exec(sql);
      return;
    } catch (error) {
      if (!isBusy(error) || Date.now() >= deadline) {
        database.close();
        throw error;
      }
      Atomics.wait(wait, 0, 0, 10);
    }
  }
}

function isBusy(error: unknown): boolean {
  return error instanceof Error && "errcode" in error && error.errcode === 5;
}

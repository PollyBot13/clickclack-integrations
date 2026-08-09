import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Worker } from "node:worker_threads";
import { openIntegrationDatabase } from "../src/storage/database.ts";

test("two concurrent cold starts converge on one applied migration", async () => {
  const directory = mkdtempSync(join(tmpdir(), "clickclack-integrations-migration-test-"));
  const filename = join(directory, "state.db");
  const barrier = new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT);
  try {
    await Promise.all([runWorker(filename, barrier), runWorker(filename, barrier)]);
    const database = openIntegrationDatabase(filename);
    const rows = database.prepare("SELECT version FROM schema_migrations ORDER BY version").all();
    database.close();
    assert.deepEqual(
      rows.map((row) => row.version),
      ["0001_initial.sql"],
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

function runWorker(filename: string, barrier: SharedArrayBuffer): Promise<void> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL("./migration-worker.fixture.ts", import.meta.url), {
      workerData: { filename, barrier },
    });
    worker.once("error", reject);
    worker.once("exit", (code) => {
      if (code === 0) {
        resolve();
      } else {
        reject(new Error(`migration worker exited with code ${code}`));
      }
    });
  });
}

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Worker } from "node:worker_threads";

test("simultaneous first acquisition has one owner and one clean busy result", async () => {
  const directory = mkdtempSync(join(tmpdir(), "clickclack-integrations-fresh-lock-test-"));
  const barrier = new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT);
  const releaseBuffer = new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT);
  const release = new Int32Array(releaseBuffer);
  try {
    const workers = [
      runWorker(directory, barrier, releaseBuffer),
      runWorker(directory, barrier, releaseBuffer),
    ];
    const results = await Promise.all(workers.map((worker) => worker.message));
    Atomics.store(release, 0, 1);
    Atomics.notify(release, 0);
    await Promise.all(workers.map((worker) => worker.exit));
    assert.deepEqual(results.sort(), ["acquired", "busy"]);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

function runWorker(
  directory: string,
  barrier: SharedArrayBuffer,
  release: SharedArrayBuffer,
): { message: Promise<string>; exit: Promise<void> } {
  const worker = new Worker(new URL("./lock-worker.fixture.ts", import.meta.url), {
    workerData: { directory, barrier, release },
  });
  return {
    message: new Promise((resolve, reject) => {
      worker.once("message", (message) => resolve(String(message)));
      worker.once("error", reject);
    }),
    exit: new Promise((resolve, reject) => {
      worker.once("error", reject);
      worker.once("exit", (code) => {
        if (code === 0) {
          resolve();
        } else {
          reject(new Error(`lock worker exited with code ${code}`));
        }
      });
    }),
  };
}

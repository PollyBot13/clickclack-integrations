import { parentPort, workerData } from "node:worker_threads";
import { PerPrLockManager } from "../src/runtime/per-pr-lock.ts";

const data = workerData as {
  directory: string;
  barrier: SharedArrayBuffer;
  release: SharedArrayBuffer;
};
const barrier = new Int32Array(data.barrier);
const release = new Int32Array(data.release);
const arrivals = Atomics.add(barrier, 0, 1) + 1;
if (arrivals === 2) {
  Atomics.notify(barrier, 0);
} else {
  Atomics.wait(barrier, 0, 1, 5000);
}

try {
  const guard = new PerPrLockManager(data.directory).tryAcquire({
    connectionId: "connection-1",
    repositoryId: 33,
    prNumber: 44,
  });
  if (!guard) {
    parentPort?.postMessage("busy");
  } else {
    parentPort?.postMessage("acquired");
    Atomics.wait(release, 0, 0, 5000);
    guard.release();
  }
} catch (error) {
  parentPort?.postMessage(`error:${error instanceof Error ? error.message : String(error)}`);
}

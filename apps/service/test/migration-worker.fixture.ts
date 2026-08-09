import { workerData } from "node:worker_threads";
import { openIntegrationDatabase } from "../src/storage/database.ts";

const data = workerData as { filename: string; barrier: SharedArrayBuffer };
const barrier = new Int32Array(data.barrier);
const arrivals = Atomics.add(barrier, 0, 1) + 1;
if (arrivals === 2) {
  Atomics.notify(barrier, 0);
} else {
  Atomics.wait(barrier, 0, 1, 5000);
}

const database = openIntegrationDatabase(data.filename);
database.close();

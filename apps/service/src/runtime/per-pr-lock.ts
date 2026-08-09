import { createHash } from "node:crypto";
import { chmodSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { ReconciliationKey } from "../storage/reconciliations.ts";

const guardSecret = Symbol("per-pr-side-effect-guard");

export class SideEffectGuard {
  private released = false;
  private readonly database: DatabaseSync;
  private readonly keyDigest: string;

  constructor(secret: symbol, database: DatabaseSync, keyDigest: string) {
    if (secret !== guardSecret) {
      throw new Error("side-effect guards can only be created by PerPrLockManager");
    }
    this.database = database;
    this.keyDigest = keyDigest;
  }

  assertKey(key: ReconciliationKey): void {
    if (this.released || digestKey(key) !== this.keyDigest) {
      throw new Error("side-effect guard is released or belongs to another PR");
    }
  }

  release(): void {
    if (this.released) {
      return;
    }
    try {
      this.database.exec("COMMIT");
    } finally {
      this.database.close();
      this.released = true;
    }
  }

  [Symbol.dispose](): void {
    this.release();
  }
}

export class PerPrLockManager {
  private readonly directory: string;

  constructor(directory: string) {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    chmodSync(directory, 0o700);
    this.directory = directory;
  }

  tryAcquire(key: ReconciliationKey): SideEffectGuard | undefined {
    validateKey(key);
    const keyDigest = digestKey(key);
    const filename = join(this.directory, `${keyDigest}.db`);
    const database = new DatabaseSync(filename);
    try {
      chmodSync(filename, 0o600);
      database.exec("PRAGMA busy_timeout = 0");
      database.exec("BEGIN IMMEDIATE");
      return new SideEffectGuard(guardSecret, database, keyDigest);
    } catch (error) {
      database.close();
      if (isBusyError(error)) {
        return undefined;
      }
      throw error;
    }
  }
}

function validateKey(key: ReconciliationKey): void {
  if (
    !key.connectionId ||
    !Number.isSafeInteger(key.repositoryId) ||
    key.repositoryId <= 0 ||
    !Number.isSafeInteger(key.prNumber) ||
    key.prNumber <= 0
  ) {
    throw new RangeError("a valid reconciliation key is required");
  }
}

function digestKey(key: ReconciliationKey): string {
  return createHash("sha256")
    .update(key.connectionId, "utf8")
    .update("\0")
    .update(String(key.repositoryId))
    .update("\0")
    .update(String(key.prNumber))
    .digest("hex");
}

function isBusyError(error: unknown): boolean {
  return error instanceof Error && "errcode" in error && error.errcode === 5;
}

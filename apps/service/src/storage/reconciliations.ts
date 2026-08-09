import type { SideEffectGuard } from "../runtime/per-pr-lock.ts";
import type { IntegrationDatabase } from "./database.ts";

export interface ReconciliationKey {
  connectionId: string;
  repositoryId: number;
  prNumber: number;
}

export interface ReconciliationHint extends ReconciliationKey {
  mappingId: string;
  mappingVersion: number;
}

export interface Fence {
  owner: string;
  generation: number;
  expiresAtMs: number;
}

interface DurableBinding {
  mapping_id: string;
  mapping_version: number;
  clickclack_installation_id: string;
  clickclack_workspace_id: string;
  clickclack_channel_id: string;
  clickclack_bot_user_id: string;
}

interface FenceRow {
  lease_owner: string | null;
  lease_expires_at_ms: number | null;
  fence_generation: number;
  dirty: number;
}

export class BindingMismatchError extends Error {
  readonly code = "reconciliation_binding_mismatch";

  constructor() {
    super("reconciliation hint does not resolve to one active durable mapping");
  }
}

export class StaleFenceError extends Error {
  readonly code = "stale_reconciliation_fence";

  constructor() {
    super("reconciliation ownership is no longer current");
  }
}

export class ReconciliationStore {
  private readonly database: IntegrationDatabase;

  constructor(database: IntegrationDatabase) {
    this.database = database;
  }

  markDirty(hint: ReconciliationHint, nowMs: number): void {
    validateHint(hint);
    validateTimestamp(nowMs);
    const binding = this.resolveBinding(hint);
    const rootNonce = `gh:${hint.repositoryId}:pr:${hint.prNumber}:root`;
    const result = this.database
      .prepare(`
        INSERT INTO github_pr_reconciliations (
          connection_id, repository_id, pr_number, mapping_id, mapping_version,
          clickclack_installation_id, clickclack_workspace_id,
          clickclack_channel_id, clickclack_bot_user_id,
          root_nonce, dirty, created_at_ms, updated_at_ms
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
        ON CONFLICT (connection_id, repository_id, pr_number) DO UPDATE SET
          dirty = 1,
          updated_at_ms = excluded.updated_at_ms
        WHERE github_pr_reconciliations.mapping_id = excluded.mapping_id
          AND github_pr_reconciliations.mapping_version = excluded.mapping_version
          AND github_pr_reconciliations.clickclack_installation_id = excluded.clickclack_installation_id
          AND github_pr_reconciliations.clickclack_workspace_id = excluded.clickclack_workspace_id
          AND github_pr_reconciliations.clickclack_channel_id = excluded.clickclack_channel_id
          AND github_pr_reconciliations.clickclack_bot_user_id = excluded.clickclack_bot_user_id
          AND github_pr_reconciliations.root_nonce = excluded.root_nonce
      `)
      .run(
        hint.connectionId,
        hint.repositoryId,
        hint.prNumber,
        binding.mapping_id,
        binding.mapping_version,
        binding.clickclack_installation_id,
        binding.clickclack_workspace_id,
        binding.clickclack_channel_id,
        binding.clickclack_bot_user_id,
        rootNonce,
        nowMs,
        nowMs,
      );
    if (result.changes !== 1) {
      throw new BindingMismatchError();
    }
  }

  acquire(
    hint: ReconciliationHint,
    guard: SideEffectGuard,
    owner: string,
    nowMs: number,
    leaseDurationMs: number,
  ): Fence {
    guard.assertKey(hint);
    if (!owner || !Number.isSafeInteger(leaseDurationMs) || leaseDurationMs <= 0) {
      throw new RangeError("owner and positive safe lease duration are required");
    }
    validateTimestamp(nowMs);
    const expiresAtMs = nowMs + leaseDurationMs;
    if (!Number.isSafeInteger(expiresAtMs)) {
      throw new RangeError("lease expiry exceeds the safe integer range");
    }

    this.database.exec("BEGIN IMMEDIATE");
    try {
      this.markDirty(hint, nowMs);
      const row = this.getFenceRow(hint);
      const generation = row.fence_generation + 1;
      this.database
        .prepare(`
          UPDATE github_pr_reconciliations
          SET lease_owner = ?, lease_expires_at_ms = ?, fence_generation = ?,
              dirty = 0, updated_at_ms = ?
          WHERE connection_id = ? AND repository_id = ? AND pr_number = ?
        `)
        .run(
          owner,
          expiresAtMs,
          generation,
          nowMs,
          hint.connectionId,
          hint.repositoryId,
          hint.prNumber,
        );
      this.database.exec("COMMIT");
      return { owner, generation, expiresAtMs };
    } catch (error) {
      this.database.exec("ROLLBACK");
      throw error;
    }
  }

  assertCurrent(key: ReconciliationKey, guard: SideEffectGuard, fence: Fence, nowMs: number): void {
    guard.assertKey(key);
    validateTimestamp(nowMs);
    const row = this.getFenceRow(key);
    if (
      row.lease_owner !== fence.owner ||
      row.fence_generation !== fence.generation ||
      row.lease_expires_at_ms === null ||
      row.lease_expires_at_ms <= nowMs
    ) {
      throw new StaleFenceError();
    }
  }

  complete(
    key: ReconciliationKey,
    guard: SideEffectGuard,
    fence: Fence,
    nowMs: number,
    applied: {
      desiredFingerprint: string;
      appliedFingerprint: string;
      providerUpdatedAt: string;
      headSha: string;
    },
  ): { needsReconcile: boolean } {
    guard.assertKey(key);
    this.database.exec("BEGIN IMMEDIATE");
    try {
      this.assertCurrent(key, guard, fence, nowMs);
      const row = this.getFenceRow(key);
      this.database
        .prepare(`
          UPDATE github_pr_reconciliations
          SET desired_fingerprint = ?, applied_fingerprint = ?,
              applied_provider_updated_at = ?, applied_head_sha = ?,
              lease_owner = NULL, lease_expires_at_ms = NULL, updated_at_ms = ?
          WHERE connection_id = ? AND repository_id = ? AND pr_number = ?
        `)
        .run(
          applied.desiredFingerprint,
          applied.appliedFingerprint,
          applied.providerUpdatedAt,
          applied.headSha,
          nowMs,
          key.connectionId,
          key.repositoryId,
          key.prNumber,
        );
      this.database.exec("COMMIT");
      return { needsReconcile: row.dirty === 1 };
    } catch (error) {
      this.database.exec("ROLLBACK");
      throw error;
    }
  }

  private resolveBinding(hint: ReconciliationHint): DurableBinding {
    const row = this.database
      .prepare(`
        SELECT m.id AS mapping_id, m.mapping_version,
               m.clickclack_installation_id, m.clickclack_workspace_id,
               m.clickclack_channel_id, i.bot_user_id AS clickclack_bot_user_id
        FROM github_repository_mappings AS m
        JOIN github_connections AS c
          ON c.id = m.connection_id AND c.installation_id = m.installation_id
        JOIN clickclack_installations AS i
          ON i.id = m.clickclack_installation_id
         AND i.api_base_url = m.clickclack_api_base_url
         AND i.workspace_id = m.clickclack_workspace_id
         AND i.bot_user_id = m.clickclack_bot_user_id
        WHERE m.id = ? AND m.mapping_version = ?
          AND m.connection_id = ? AND m.repository_id = ?
          AND m.state = 'active' AND c.state = 'active' AND i.state = 'active'
      `)
      .get(hint.mappingId, hint.mappingVersion, hint.connectionId, hint.repositoryId) as
      | DurableBinding
      | undefined;
    if (!row) {
      throw new BindingMismatchError();
    }
    return row;
  }

  private getFenceRow(key: ReconciliationKey): FenceRow {
    const row = this.database
      .prepare(`
        SELECT lease_owner, lease_expires_at_ms, fence_generation, dirty
        FROM github_pr_reconciliations
        WHERE connection_id = ? AND repository_id = ? AND pr_number = ?
      `)
      .get(key.connectionId, key.repositoryId, key.prNumber) as FenceRow | undefined;
    if (!row) {
      throw new BindingMismatchError();
    }
    return row;
  }
}

function validateHint(hint: ReconciliationHint): void {
  if (
    !hint.connectionId ||
    !hint.mappingId ||
    !Number.isSafeInteger(hint.repositoryId) ||
    hint.repositoryId <= 0 ||
    !Number.isSafeInteger(hint.prNumber) ||
    hint.prNumber <= 0 ||
    !Number.isSafeInteger(hint.mappingVersion) ||
    hint.mappingVersion <= 0
  ) {
    throw new RangeError("a valid reconciliation hint is required");
  }
}

function validateTimestamp(value: number): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError("timestamp must be a non-negative safe integer");
  }
}

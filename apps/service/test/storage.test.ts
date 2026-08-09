import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { PerPrLockManager } from "../src/runtime/per-pr-lock.ts";
import { DeliveryCollisionError, DeliveryStore } from "../src/storage/deliveries.ts";
import {
  BindingMismatchError,
  ReconciliationStore,
  type ReconciliationHint,
} from "../src/storage/reconciliations.ts";
import { withDatabase, withEmptyDatabase } from "./helpers.ts";

const hint: ReconciliationHint = {
  connectionId: "connection-1",
  repositoryId: 33,
  prNumber: 44,
  mappingId: "mapping-1",
  mappingVersion: 1,
};

function withLocks(run: (manager: PerPrLockManager) => void): void {
  const directory = mkdtempSync(join(tmpdir(), "clickclack-integrations-lock-test-"));
  try {
    run(new PerPrLockManager(directory));
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

test("deduplicates a delivery only within its connection and detects collisions", () =>
  withDatabase((database) => {
    const store = new DeliveryStore(database);
    const delivery = {
      connectionId: "connection-1",
      deliveryId: "delivery-1",
      eventType: "pull_request" as const,
      action: "opened" as const,
      installationId: 22,
      repositoryId: 33,
      prNumber: 44,
      mappingId: "mapping-1",
      mappingVersion: 1,
      bodySha256: "a".repeat(64),
      receivedAtMs: 100,
    };
    assert.deepEqual(store.receive(delivery), { inserted: true });
    assert.deepEqual(store.receive(delivery), { inserted: false });
    assert.throws(
      () => store.receive({ ...delivery, bodySha256: "b".repeat(64) }),
      DeliveryCollisionError,
    );
  }));

test("prevents cross-connection active mapping collisions by installation identity", () =>
  withDatabase((database) => {
    database
      .prepare(`
        INSERT INTO github_connections (
          id, webhook_endpoint_id, app_id, installation_id,
          webhook_secret_ref, app_private_key_ref, state, created_at_ms, updated_at_ms
        ) VALUES ('connection-2', 'endpoint-2', 12, 23,
          'secret://webhook-2', 'secret://app-2', 'active', 1, 1)
      `)
      .run();
    assert.throws(() =>
      database
        .prepare(`
          INSERT INTO github_repository_mappings (
            id, connection_id, installation_id, repository_id,
            clickclack_installation_id, clickclack_api_base_url,
            clickclack_workspace_id, clickclack_channel_id,
            clickclack_bot_user_id, mapping_version, authority_mode,
            state, created_at_ms, updated_at_ms
          ) VALUES ('mapping-2', 'connection-2', 23, 33, 'cc-1',
            'https://clickclack.test/', 'workspace-1', 'channel-2',
            'bot-1', 1, 'channel_bound', 'active', 1, 1)
        `)
        .run(),
    );
  }));

test("prevents one bot identity from backing two workspace installation rows", () =>
  withDatabase((database) => {
    assert.throws(() =>
      database
        .prepare(`
          INSERT INTO clickclack_installations (
            id, api_base_url, workspace_id, bot_user_id, token_id, token_ref,
            state, created_at_ms, updated_at_ms
          ) VALUES ('cc-2', 'https://clickclack.test', 'workspace-2', 'bot-1',
            'token-2', 'secret://cc-2', 'pending', 1, 1)
        `)
        .run(),
    );
  }));

test("rejects non-canonical ClickClack origin aliases", () =>
  withDatabase((database) => {
    for (const origin of [
      "https://clickclack.test/",
      "HTTPS://CLICKCLACK.TEST",
      "https://clickclack.test:443",
      "https://clickclack.test:0443",
      "https://clickclack.test.",
      " https://clickclack.test",
      "https://clickclack.test ",
      "https://%63lickclack.test",
      "https://user@clickclack.test",
      "https://clickclack.test/path",
    ]) {
      assert.throws(() =>
        database
          .prepare(`
            INSERT INTO clickclack_installations (
              id, api_base_url, workspace_id, bot_user_id, token_id, token_ref,
              state, created_at_ms, updated_at_ms
            ) VALUES (?, ?, ?, ?, ?, ?, 'pending', 1, 1)
          `)
          .run(
            `cc-${origin}`,
            origin,
            `workspace-${origin}`,
            `bot-${origin}`,
            `token-${origin}`,
            "secret://test",
          ),
      );
    }
  }));

test("makes primary and authority identities immutable before dependent rows exist", () =>
  withEmptyDatabase((database) => {
    database.exec(`
      INSERT INTO clickclack_installations (
        id, api_base_url, workspace_id, bot_user_id, token_id, token_ref,
        state, created_at_ms, updated_at_ms
      ) VALUES ('cc-standalone', 'https://standalone.test', 'workspace-standalone',
        'bot-standalone', 'token-standalone', 'secret://cc-standalone', 'pending', 1, 1);
      INSERT INTO github_connections (
        id, webhook_endpoint_id, app_id, installation_id,
        webhook_secret_ref, app_private_key_ref, state, created_at_ms, updated_at_ms
      ) VALUES ('connection-standalone', 'endpoint-standalone', 101, 202,
        'secret://webhook-standalone', 'secret://app-standalone', 'pending', 1, 1);
    `);
    assert.throws(() =>
      database.exec(
        "UPDATE clickclack_installations SET id = 'cc-renamed' WHERE id = 'cc-standalone'",
      ),
    );
    assert.throws(() =>
      database.exec(
        "UPDATE github_connections SET id = 'connection-renamed' WHERE id = 'connection-standalone'",
      ),
    );

    database.exec(`
      UPDATE clickclack_installations
      SET channel_authority_proven = 1, state = 'active'
      WHERE id = 'cc-standalone';
      UPDATE github_connections SET state = 'active' WHERE id = 'connection-standalone';
      INSERT INTO github_repository_mappings (
        id, connection_id, installation_id, repository_id,
        clickclack_installation_id, clickclack_api_base_url,
        clickclack_workspace_id, clickclack_channel_id, clickclack_bot_user_id,
        mapping_version, authority_mode, state, created_at_ms, updated_at_ms
      ) VALUES ('mapping-standalone', 'connection-standalone', 202, 303,
        'cc-standalone', 'https://standalone.test', 'workspace-standalone',
        'channel-standalone', 'bot-standalone', 1, 'channel_bound', 'active', 1, 1);
    `);
    assert.throws(() =>
      database.exec(
        "UPDATE github_repository_mappings SET id = 'mapping-renamed' WHERE id = 'mapping-standalone'",
      ),
    );
    assert.throws(() =>
      database.exec(
        "UPDATE github_repository_mappings SET authority_mode = 'workspace_residual_accepted' WHERE id = 'mapping-standalone'",
      ),
    );
  }));

test("derives every reconciliation binding from canonical durable rows", () =>
  withDatabase((database) => {
    const store = new ReconciliationStore(database);
    store.markDirty(hint, 100);
    const row = database
      .prepare(`
        SELECT mapping_id, mapping_version, clickclack_installation_id,
               clickclack_workspace_id, clickclack_channel_id,
               clickclack_bot_user_id, root_nonce
        FROM github_pr_reconciliations
      `)
      .get() as Record<string, unknown>;
    assert.deepEqual(
      { ...row },
      {
        mapping_id: "mapping-1",
        mapping_version: 1,
        clickclack_installation_id: "cc-1",
        clickclack_workspace_id: "workspace-1",
        clickclack_channel_id: "channel-1",
        clickclack_bot_user_id: "bot-1",
        root_nonce: "gh:33:pr:44:root",
      },
    );

    for (const invalid of [
      { ...hint, connectionId: "connection-evil" },
      { ...hint, repositoryId: 999 },
      { ...hint, mappingId: "mapping-evil" },
      { ...hint, mappingVersion: 2 },
    ]) {
      assert.throws(() => store.markDirty(invalid, 101), BindingMismatchError);
    }
  }));

test("makes connection, installation, mapping, root, and route identities immutable", () =>
  withDatabase((database) => {
    const store = new ReconciliationStore(database);
    store.markDirty(hint, 100);
    database
      .prepare(`
        UPDATE github_pr_reconciliations
        SET root_message_id = 'message-1', root_route = 'route-1'
      `)
      .run();

    const mutations = [
      "UPDATE github_connections SET id = 'connection-evil' WHERE id = 'connection-1'",
      "UPDATE github_connections SET installation_id = 999 WHERE id = 'connection-1'",
      "UPDATE clickclack_installations SET id = 'cc-evil' WHERE id = 'cc-1'",
      "UPDATE clickclack_installations SET bot_user_id = 'bot-evil' WHERE id = 'cc-1'",
      "UPDATE clickclack_installations SET token_ref = 'secret://evil' WHERE id = 'cc-1'",
      "UPDATE github_repository_mappings SET id = 'mapping-evil' WHERE id = 'mapping-1'",
      "UPDATE github_repository_mappings SET authority_mode = 'workspace_residual_accepted' WHERE id = 'mapping-1'",
      "UPDATE github_repository_mappings SET clickclack_channel_id = 'channel-evil' WHERE id = 'mapping-1'",
      "UPDATE github_pr_reconciliations SET root_message_id = NULL",
      "UPDATE github_pr_reconciliations SET root_message_id = 'message-2'",
      "UPDATE github_pr_reconciliations SET root_route = NULL",
      "UPDATE github_pr_reconciliations SET root_route = 'route-2'",
    ];
    for (const sql of mutations) {
      assert.throws(() => database.exec(sql), sql);
    }
  }));

test("holds an OS-released per-PR writer lock across the remote ambiguity window", () =>
  withDatabase((database) =>
    withLocks((manager) => {
      const store = new ReconciliationStore(database);
      const firstGuard = manager.tryAcquire(hint);
      assert.ok(firstGuard);
      const firstFence = store.acquire(hint, firstGuard, "worker-a", 100, 50);

      assert.equal(manager.tryAcquire(hint), undefined);
      store.markDirty(hint, 151);
      assert.equal(manager.tryAcquire(hint), undefined);
      assert.throws(
        () => store.assertCurrent(hint, firstGuard, firstFence, 151),
        /no longer current/,
      );

      firstGuard.release();
      assert.throws(() => store.assertCurrent(hint, firstGuard, firstFence, 152), /released/);
      const secondGuard = manager.tryAcquire(hint);
      assert.ok(secondGuard);
      const secondFence = store.acquire(hint, secondGuard, "worker-b", 152, 50);
      assert.ok(secondFence.generation > firstFence.generation);
      secondGuard.release();
    }),
  ));

test("preserves a dirty hint received during reconciliation", () =>
  withDatabase((database) =>
    withLocks((manager) => {
      const store = new ReconciliationStore(database);
      const guard = manager.tryAcquire(hint);
      assert.ok(guard);
      const fence = store.acquire(hint, guard, "worker-a", 100, 50);
      store.markDirty(hint, 110);
      assert.deepEqual(
        store.complete(hint, guard, fence, 120, {
          desiredFingerprint: "a".repeat(64),
          appliedFingerprint: "a".repeat(64),
          providerUpdatedAt: "2026-08-09T16:00:00Z",
          headSha: "abcdef0123456789",
        }),
        { needsReconcile: true },
      );
      guard.release();
    }),
  ));

test("rejects unsafe numeric lease inputs", () =>
  withDatabase((database) =>
    withLocks((manager) => {
      const store = new ReconciliationStore(database);
      const guard = manager.tryAcquire(hint);
      assert.ok(guard);
      assert.throws(() => store.acquire(hint, guard, "worker", Number.NaN, 50), RangeError);
      assert.throws(
        () => store.acquire(hint, guard, "worker", Number.MAX_SAFE_INTEGER, 1),
        RangeError,
      );
      guard.release();
    }),
  ));

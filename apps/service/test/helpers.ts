import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { openIntegrationDatabase } from "../src/storage/database.ts";

export function withDatabase(run: (database: DatabaseSync) => void): void {
  withEmptyDatabase((database) => {
    seedIdentities(database);
    run(database);
  });
}

export function withEmptyDatabase(run: (database: DatabaseSync) => void): void {
  const directory = mkdtempSync(join(tmpdir(), "clickclack-integrations-test-"));
  const database = openIntegrationDatabase(join(directory, "state.db"));
  try {
    run(database);
  } finally {
    database.close();
    rmSync(directory, { recursive: true, force: true });
  }
}

export function seedIdentities(database: DatabaseSync): void {
  database
    .prepare(`
      INSERT INTO clickclack_installations (
        id, api_base_url, workspace_id, bot_user_id, token_id, token_ref,
        channel_authority_proven, state, created_at_ms, updated_at_ms
      ) VALUES ('cc-1', 'https://clickclack.test', 'workspace-1', 'bot-1',
        'token-1', 'secret://cc-1', 1, 'active', 1, 1)
    `)
    .run();
  database
    .prepare(`
      INSERT INTO github_connections (
        id, webhook_endpoint_id, app_id, installation_id,
        webhook_secret_ref, app_private_key_ref, state, created_at_ms, updated_at_ms
      ) VALUES ('connection-1', 'endpoint-1', 11, 22,
        'secret://webhook-1', 'secret://app-1', 'active', 1, 1)
    `)
    .run();
  database
    .prepare(`
      INSERT INTO github_repository_mappings (
        id, connection_id, installation_id, repository_id,
        clickclack_installation_id, clickclack_api_base_url,
        clickclack_workspace_id, clickclack_channel_id, clickclack_bot_user_id,
        mapping_version, authority_mode, state, created_at_ms, updated_at_ms
      ) VALUES ('mapping-1', 'connection-1', 22, 33, 'cc-1',
        'https://clickclack.test', 'workspace-1', 'channel-1', 'bot-1', 1,
        'channel_bound', 'active', 1, 1)
    `)
    .run();
}

import type { IntegrationDatabase } from "./database.ts";

export interface DeliveryEnvelope {
  connectionId: string;
  deliveryId: string;
  eventType: "pull_request";
  action: "opened" | "synchronize";
  installationId: number;
  repositoryId: number;
  prNumber: number;
  mappingId: string;
  mappingVersion: number;
  bodySha256: string;
  receivedAtMs: number;
}

interface StoredDelivery {
  event_type: string;
  action: string;
  installation_id: number;
  repository_id: number;
  pr_number: number;
  mapping_id: string;
  mapping_version: number;
  body_sha256: string;
}

export class DeliveryCollisionError extends Error {
  readonly code = "delivery_identity_collision";

  constructor() {
    super("delivery identity was reused with different verified metadata");
  }
}

export class DeliveryStore {
  private readonly database: IntegrationDatabase;

  constructor(database: IntegrationDatabase) {
    this.database = database;
  }

  receive(envelope: DeliveryEnvelope): { inserted: boolean } {
    const result = this.database
      .prepare(`
        INSERT INTO github_deliveries (
          connection_id, delivery_id, event_type, action, installation_id,
          repository_id, pr_number, mapping_id, mapping_version,
          body_sha256, received_at_ms
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (connection_id, delivery_id) DO NOTHING
      `)
      .run(
        envelope.connectionId,
        envelope.deliveryId,
        envelope.eventType,
        envelope.action,
        envelope.installationId,
        envelope.repositoryId,
        envelope.prNumber,
        envelope.mappingId,
        envelope.mappingVersion,
        envelope.bodySha256,
        envelope.receivedAtMs,
      );

    if (result.changes === 1) {
      return { inserted: true };
    }

    const existing = this.database
      .prepare(`
        SELECT event_type, action, installation_id, repository_id, pr_number,
               mapping_id, mapping_version, body_sha256
        FROM github_deliveries
        WHERE connection_id = ? AND delivery_id = ?
      `)
      .get(envelope.connectionId, envelope.deliveryId) as StoredDelivery | undefined;

    if (
      !existing ||
      existing.event_type !== envelope.eventType ||
      existing.action !== envelope.action ||
      existing.installation_id !== envelope.installationId ||
      existing.repository_id !== envelope.repositoryId ||
      existing.pr_number !== envelope.prNumber ||
      existing.mapping_id !== envelope.mappingId ||
      existing.mapping_version !== envelope.mappingVersion ||
      existing.body_sha256 !== envelope.bodySha256
    ) {
      throw new DeliveryCollisionError();
    }

    return { inserted: false };
  }
}

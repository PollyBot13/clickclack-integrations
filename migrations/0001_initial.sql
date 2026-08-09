CREATE TABLE clickclack_installations (
  id TEXT PRIMARY KEY,
  api_base_url TEXT NOT NULL CHECK (api_base_url = canonical_origin(api_base_url)),
  workspace_id TEXT NOT NULL,
  bot_user_id TEXT NOT NULL,
  token_id TEXT NOT NULL,
  token_ref TEXT NOT NULL,
  channel_authority_proven INTEGER NOT NULL DEFAULT 0 CHECK (channel_authority_proven IN (0, 1)),
  state TEXT NOT NULL CHECK (state IN ('pending', 'active', 'paused', 'revoked')),
  created_at_ms INTEGER NOT NULL,
  updated_at_ms INTEGER NOT NULL,
  UNIQUE (api_base_url, workspace_id),
  UNIQUE (api_base_url, bot_user_id),
  UNIQUE (api_base_url, token_id),
  UNIQUE (id, api_base_url, workspace_id, bot_user_id)
);

CREATE TRIGGER immutable_clickclack_installation_identity
BEFORE UPDATE OF id, api_base_url, workspace_id, bot_user_id, token_id, token_ref
ON clickclack_installations
BEGIN
  SELECT RAISE(ABORT, 'clickclack installation identity is immutable');
END;

CREATE TABLE github_connections (
  id TEXT PRIMARY KEY,
  provider_slug TEXT NOT NULL DEFAULT 'github' CHECK (provider_slug = 'github'),
  webhook_endpoint_id TEXT NOT NULL UNIQUE,
  app_id INTEGER NOT NULL CHECK (app_id > 0),
  installation_id INTEGER NOT NULL CHECK (installation_id > 0),
  webhook_secret_ref TEXT NOT NULL,
  app_private_key_ref TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('pending', 'active', 'paused', 'revoked')),
  created_at_ms INTEGER NOT NULL,
  updated_at_ms INTEGER NOT NULL,
  UNIQUE (app_id, installation_id),
  UNIQUE (id, installation_id)
);

CREATE TRIGGER immutable_github_connection_identity
BEFORE UPDATE OF id, provider_slug, webhook_endpoint_id, app_id, installation_id,
  webhook_secret_ref, app_private_key_ref
ON github_connections
BEGIN
  SELECT RAISE(ABORT, 'github connection identity is immutable');
END;

CREATE TABLE github_repository_mappings (
  id TEXT PRIMARY KEY,
  connection_id TEXT NOT NULL,
  provider_slug TEXT NOT NULL DEFAULT 'github' CHECK (provider_slug = 'github'),
  installation_id INTEGER NOT NULL CHECK (installation_id > 0),
  repository_id INTEGER NOT NULL CHECK (repository_id > 0),
  clickclack_installation_id TEXT NOT NULL,
  clickclack_api_base_url TEXT NOT NULL,
  clickclack_workspace_id TEXT NOT NULL,
  clickclack_channel_id TEXT NOT NULL,
  clickclack_bot_user_id TEXT NOT NULL,
  mapping_version INTEGER NOT NULL CHECK (mapping_version > 0),
  authority_mode TEXT NOT NULL DEFAULT 'pending'
    CHECK (authority_mode IN ('pending', 'channel_bound', 'workspace_residual_accepted')),
  state TEXT NOT NULL CHECK (state IN ('pending', 'active', 'paused', 'revoked')),
  created_at_ms INTEGER NOT NULL,
  updated_at_ms INTEGER NOT NULL,
  CHECK (state <> 'active' OR authority_mode <> 'pending'),
  FOREIGN KEY (connection_id, installation_id)
    REFERENCES github_connections(id, installation_id),
  FOREIGN KEY (
    clickclack_installation_id, clickclack_api_base_url,
    clickclack_workspace_id, clickclack_bot_user_id
  ) REFERENCES clickclack_installations(id, api_base_url, workspace_id, bot_user_id),
  UNIQUE (connection_id, repository_id, mapping_version),
  UNIQUE (id, connection_id, repository_id, mapping_version),
  UNIQUE (
    id, connection_id, repository_id, mapping_version,
    clickclack_installation_id, clickclack_workspace_id,
    clickclack_channel_id, clickclack_bot_user_id
  )
);

CREATE UNIQUE INDEX one_active_mapping_per_connection_repository
  ON github_repository_mappings (connection_id, repository_id)
  WHERE state = 'active';

CREATE UNIQUE INDEX one_active_repository_workspace_mapping
  ON github_repository_mappings (
    provider_slug,
    repository_id,
    clickclack_installation_id
  )
  WHERE state = 'active';

CREATE TRIGGER immutable_github_mapping_identity
BEFORE UPDATE OF id, connection_id, provider_slug, installation_id, repository_id,
  clickclack_installation_id, clickclack_api_base_url,
  clickclack_workspace_id, clickclack_channel_id,
  clickclack_bot_user_id, mapping_version, authority_mode
ON github_repository_mappings
BEGIN
  SELECT RAISE(ABORT, 'github mapping identity is immutable');
END;

CREATE TABLE github_deliveries (
  connection_id TEXT NOT NULL,
  delivery_id TEXT NOT NULL,
  event_type TEXT NOT NULL CHECK (event_type = 'pull_request'),
  action TEXT NOT NULL CHECK (action IN ('opened', 'synchronize')),
  installation_id INTEGER NOT NULL CHECK (installation_id > 0),
  repository_id INTEGER NOT NULL CHECK (repository_id > 0),
  pr_number INTEGER NOT NULL CHECK (pr_number > 0),
  mapping_id TEXT NOT NULL,
  mapping_version INTEGER NOT NULL CHECK (mapping_version > 0),
  body_sha256 TEXT NOT NULL CHECK (length(body_sha256) = 64),
  received_at_ms INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'processing', 'retry', 'dead_letter', 'complete', 'terminal')),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  next_attempt_at_ms INTEGER,
  last_error_code TEXT,
  last_error_text TEXT CHECK (last_error_text IS NULL OR length(last_error_text) <= 512),
  PRIMARY KEY (connection_id, delivery_id),
  FOREIGN KEY (connection_id, installation_id)
    REFERENCES github_connections(id, installation_id),
  FOREIGN KEY (mapping_id, connection_id, repository_id, mapping_version)
    REFERENCES github_repository_mappings(id, connection_id, repository_id, mapping_version)
);

CREATE INDEX github_deliveries_runnable
  ON github_deliveries (status, next_attempt_at_ms, received_at_ms);

CREATE TABLE github_pr_reconciliations (
  connection_id TEXT NOT NULL,
  repository_id INTEGER NOT NULL CHECK (repository_id > 0),
  pr_number INTEGER NOT NULL CHECK (pr_number > 0),
  mapping_id TEXT NOT NULL,
  mapping_version INTEGER NOT NULL CHECK (mapping_version > 0),
  clickclack_installation_id TEXT NOT NULL,
  clickclack_workspace_id TEXT NOT NULL,
  clickclack_channel_id TEXT NOT NULL,
  clickclack_bot_user_id TEXT NOT NULL,
  root_nonce TEXT NOT NULL,
  root_message_id TEXT,
  root_route TEXT,
  desired_fingerprint TEXT,
  applied_fingerprint TEXT,
  applied_provider_updated_at TEXT,
  applied_head_sha TEXT,
  lease_owner TEXT,
  lease_expires_at_ms INTEGER,
  fence_generation INTEGER NOT NULL DEFAULT 0 CHECK (fence_generation >= 0),
  dirty INTEGER NOT NULL DEFAULT 1 CHECK (dirty IN (0, 1)),
  created_at_ms INTEGER NOT NULL,
  updated_at_ms INTEGER NOT NULL,
  PRIMARY KEY (connection_id, repository_id, pr_number),
  UNIQUE (clickclack_installation_id, root_nonce),
  CHECK (root_nonce = 'gh:' || repository_id || ':pr:' || pr_number || ':root'),
  FOREIGN KEY (
    mapping_id, connection_id, repository_id, mapping_version,
    clickclack_installation_id, clickclack_workspace_id,
    clickclack_channel_id, clickclack_bot_user_id
  ) REFERENCES github_repository_mappings(
    id, connection_id, repository_id, mapping_version,
    clickclack_installation_id, clickclack_workspace_id,
    clickclack_channel_id, clickclack_bot_user_id
  )
);

CREATE TRIGGER immutable_reconciliation_binding
BEFORE UPDATE OF connection_id, repository_id, pr_number, mapping_id,
  mapping_version, clickclack_installation_id, clickclack_workspace_id,
  clickclack_channel_id, clickclack_bot_user_id, root_nonce
ON github_pr_reconciliations
BEGIN
  SELECT RAISE(ABORT, 'reconciliation binding is immutable');
END;

CREATE TRIGGER root_message_assignment_once
BEFORE UPDATE OF root_message_id
ON github_pr_reconciliations
WHEN OLD.root_message_id IS NOT NULL AND NEW.root_message_id IS NOT OLD.root_message_id
BEGIN
  SELECT RAISE(ABORT, 'root message identity is assignment-once');
END;

CREATE TRIGGER root_route_assignment_once
BEFORE UPDATE OF root_route
ON github_pr_reconciliations
WHEN OLD.root_route IS NOT NULL AND NEW.root_route IS NOT OLD.root_route
BEGIN
  SELECT RAISE(ABORT, 'root route is assignment-once');
END;

-- FlowBack Schema Initialization (MySQL 8)
-- Matches the 8-table application schema verified against Hibernate ddl-auto=validate.

CREATE TABLE users (
    id CHAR(36) NOT NULL,
    email VARCHAR(255) NOT NULL,
    password_hash VARCHAR(255) NOT NULL,
    display_name VARCHAR(120) NOT NULL,
    is_active TINYINT(1) NOT NULL DEFAULT 1,
    created_at DATETIME(3) NOT NULL,
    updated_at DATETIME(3) NOT NULL,
    PRIMARY KEY (id),
    UNIQUE KEY uq_users_email (email)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE workspaces (
    id CHAR(36) NOT NULL,
    name VARCHAR(160) NOT NULL,
    dashboard_id VARCHAR(100) NOT NULL,
    client_slug VARCHAR(100) DEFAULT NULL,
    current_server_version INT NOT NULL DEFAULT 0,
    schema_version INT NOT NULL DEFAULT 1,
    created_at DATETIME(3) NOT NULL,
    updated_at DATETIME(3) NOT NULL,
    PRIMARY KEY (id),
    KEY idx_workspaces_client_slug (client_slug)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE workspace_members (
    id CHAR(36) NOT NULL,
    workspace_id CHAR(36) NOT NULL,
    user_id CHAR(36) NOT NULL,
    role VARCHAR(16) NOT NULL,
    created_at DATETIME(3) NOT NULL,
    PRIMARY KEY (id),
    UNIQUE KEY uq_workspace_member (workspace_id, user_id),
    KEY idx_members_user (user_id),
    CONSTRAINT fk_members_user FOREIGN KEY (user_id) REFERENCES users (id),
    CONSTRAINT fk_members_workspace FOREIGN KEY (workspace_id) REFERENCES workspaces (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE device_sessions (
    id CHAR(36) NOT NULL,
    user_id CHAR(36) NOT NULL,
    refresh_token_hash VARCHAR(255) DEFAULT NULL,
    previous_refresh_token_hash VARCHAR(255) DEFAULT NULL,
    device_label VARCHAR(120) DEFAULT NULL,
    last_seen_at DATETIME(3) NOT NULL,
    expires_at DATETIME(3) NOT NULL,
    revoked_at DATETIME(3) DEFAULT NULL,
    revoked_reason VARCHAR(64) DEFAULT NULL,
    created_at DATETIME(3) NOT NULL,
    PRIMARY KEY (id),
    KEY idx_sessions_user (user_id),
    KEY idx_sessions_refresh_hash (refresh_token_hash),
    CONSTRAINT fk_sessions_user FOREIGN KEY (user_id) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE workspace_snapshots (
    id CHAR(36) NOT NULL,
    workspace_id CHAR(36) NOT NULL,
    server_version INT NOT NULL,
    schema_version INT NOT NULL,
    snapshot_json JSON NOT NULL,
    reason VARCHAR(64) NOT NULL,
    created_by_user_id CHAR(36) NOT NULL,
    device_session_id CHAR(36) DEFAULT NULL,
    created_at DATETIME(3) NOT NULL,
    PRIMARY KEY (id),
    UNIQUE KEY uq_snapshots_workspace_version (workspace_id, server_version),
    KEY fk_snapshots_user (created_by_user_id),
    KEY fk_snapshots_session (device_session_id),
    CONSTRAINT fk_snapshots_session FOREIGN KEY (device_session_id) REFERENCES device_sessions (id),
    CONSTRAINT fk_snapshots_user FOREIGN KEY (created_by_user_id) REFERENCES users (id),
    CONSTRAINT fk_snapshots_workspace FOREIGN KEY (workspace_id) REFERENCES workspaces (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE sync_operations (
    id CHAR(36) NOT NULL,
    workspace_id CHAR(36) NOT NULL,
    idempotency_key VARCHAR(128) NOT NULL,
    user_id CHAR(36) NOT NULL,
    device_session_id CHAR(36) DEFAULT NULL,
    base_server_version INT NOT NULL,
    local_revision INT NOT NULL,
    resulting_server_version INT DEFAULT NULL,
    snapshot_id CHAR(36) DEFAULT NULL,
    outcome VARCHAR(16) NOT NULL,
    response_status INT NOT NULL,
    response_payload_json JSON NOT NULL,
    created_at DATETIME(3) NOT NULL,
    PRIMARY KEY (id),
    UNIQUE KEY uq_sync_workspace_idempotency (workspace_id, idempotency_key),
    KEY fk_sync_user (user_id),
    KEY fk_sync_session (device_session_id),
    KEY fk_sync_snapshot (snapshot_id),
    KEY idx_sync_workspace_created (workspace_id, created_at),
    CONSTRAINT fk_sync_session FOREIGN KEY (device_session_id) REFERENCES device_sessions (id),
    CONSTRAINT fk_sync_snapshot FOREIGN KEY (snapshot_id) REFERENCES workspace_snapshots (id),
    CONSTRAINT fk_sync_user FOREIGN KEY (user_id) REFERENCES users (id),
    CONSTRAINT fk_sync_workspace FOREIGN KEY (workspace_id) REFERENCES workspaces (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE state_conflicts (
    id CHAR(36) NOT NULL,
    workspace_id CHAR(36) NOT NULL,
    sync_operation_id CHAR(36) NOT NULL,
    base_server_version INT NOT NULL,
    server_version INT NOT NULL,
    server_snapshot_id CHAR(36) NOT NULL,
    client_snapshot_json JSON NOT NULL,
    status VARCHAR(16) NOT NULL,
    resolution_strategy VARCHAR(32) DEFAULT NULL,
    resolved_snapshot_id CHAR(36) DEFAULT NULL,
    resolved_by_user_id CHAR(36) DEFAULT NULL,
    created_at DATETIME(3) NOT NULL,
    resolved_at DATETIME(3) DEFAULT NULL,
    PRIMARY KEY (id),
    KEY fk_conflicts_sync_op (sync_operation_id),
    KEY fk_conflicts_server_snapshot (server_snapshot_id),
    KEY fk_conflicts_resolved_snapshot (resolved_snapshot_id),
    KEY fk_conflicts_resolved_by (resolved_by_user_id),
    KEY idx_conflicts_workspace_status (workspace_id, status),
    CONSTRAINT fk_conflicts_resolved_by FOREIGN KEY (resolved_by_user_id) REFERENCES users (id),
    CONSTRAINT fk_conflicts_resolved_snapshot FOREIGN KEY (resolved_snapshot_id) REFERENCES workspace_snapshots (id),
    CONSTRAINT fk_conflicts_server_snapshot FOREIGN KEY (server_snapshot_id) REFERENCES workspace_snapshots (id),
    CONSTRAINT fk_conflicts_sync_op FOREIGN KEY (sync_operation_id) REFERENCES sync_operations (id),
    CONSTRAINT fk_conflicts_workspace FOREIGN KEY (workspace_id) REFERENCES workspaces (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE recovery_events (
    id CHAR(36) NOT NULL,
    workspace_id CHAR(36) NOT NULL,
    actor_user_id CHAR(36) NOT NULL,
    device_session_id CHAR(36) DEFAULT NULL,
    event_type VARCHAR(32) NOT NULL,
    source_snapshot_id CHAR(36) DEFAULT NULL,
    target_snapshot_id CHAR(36) DEFAULT NULL,
    details_json JSON DEFAULT NULL,
    created_at DATETIME(3) NOT NULL,
    PRIMARY KEY (id),
    KEY fk_recovery_actor (actor_user_id),
    KEY fk_recovery_session (device_session_id),
    KEY fk_recovery_source_snapshot (source_snapshot_id),
    KEY fk_recovery_target_snapshot (target_snapshot_id),
    KEY idx_recovery_workspace_created (workspace_id, created_at),
    CONSTRAINT fk_recovery_actor FOREIGN KEY (actor_user_id) REFERENCES users (id),
    CONSTRAINT fk_recovery_session FOREIGN KEY (device_session_id) REFERENCES device_sessions (id),
    CONSTRAINT fk_recovery_source_snapshot FOREIGN KEY (source_snapshot_id) REFERENCES workspace_snapshots (id),
    CONSTRAINT fk_recovery_target_snapshot FOREIGN KEY (target_snapshot_id) REFERENCES workspace_snapshots (id),
    CONSTRAINT fk_recovery_workspace FOREIGN KEY (workspace_id) REFERENCES workspaces (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

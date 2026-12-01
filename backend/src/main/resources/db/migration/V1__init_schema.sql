-- FlowBack Initial Schema (MySQL 8)
-- Isolates workspaces, active sessions, and snapshots by owning user_id.

CREATE TABLE users (
    id CHAR(36) NOT NULL,
    email VARCHAR(255) NOT NULL,
    password_hash VARCHAR(255) NOT NULL,
    full_name VARCHAR(120) NOT NULL,
    role VARCHAR(32) NOT NULL DEFAULT 'USER',
    created_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
    updated_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
    PRIMARY KEY (id),
    UNIQUE KEY uk_users_email (email)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE workspaces (
    id CHAR(36) NOT NULL,
    user_id CHAR(36) NOT NULL,
    name VARCHAR(80) NOT NULL,
    description VARCHAR(250) NULL,
    version BIGINT NOT NULL DEFAULT 0,
    created_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
    updated_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
    PRIMARY KEY (id),
    UNIQUE KEY uk_workspaces_id_user (id, user_id),
    INDEX idx_workspaces_user_updated (user_id, updated_at DESC),
    CONSTRAINT fk_workspaces_user
        FOREIGN KEY (user_id) REFERENCES users (id)
        ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE workspace_sessions (
    id CHAR(36) NOT NULL,
    workspace_id CHAR(36) NOT NULL,
    user_id CHAR(36) NOT NULL,
    period VARCHAR(16) NOT NULL DEFAULT '6',
    notes LONGTEXT NOT NULL,
    scroll_y INT NOT NULL DEFAULT 0,
    last_saved_at TIMESTAMP(6) NULL,
    created_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
    updated_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
    PRIMARY KEY (id),
    UNIQUE KEY uk_sessions_workspace (workspace_id),
    INDEX idx_sessions_user (user_id),
    CONSTRAINT chk_sessions_scroll_y CHECK (scroll_y >= 0),
    CONSTRAINT fk_sessions_workspace_user
        FOREIGN KEY (workspace_id, user_id) REFERENCES workspaces (id, user_id)
        ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE snapshots (
    id CHAR(36) NOT NULL,
    workspace_id CHAR(36) NOT NULL,
    user_id CHAR(36) NOT NULL,
    period VARCHAR(16) NOT NULL,
    notes LONGTEXT NOT NULL,
    scroll_y INT NOT NULL DEFAULT 0,
    reason VARCHAR(32) NOT NULL DEFAULT 'manual',
    created_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
    PRIMARY KEY (id),
    INDEX idx_snapshots_workspace_created (workspace_id, created_at DESC),
    INDEX idx_snapshots_user_created (user_id, created_at DESC),
    CONSTRAINT chk_snapshots_scroll_y CHECK (scroll_y >= 0),
    CONSTRAINT fk_snapshots_workspace_user
        FOREIGN KEY (workspace_id, user_id) REFERENCES workspaces (id, user_id)
        ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

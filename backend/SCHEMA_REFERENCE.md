# FlowBack Existing Database Schema Reference (`flowback_db`)

> **Purpose:** Documents confirmed schema facts from the existing MySQL 8 database `flowback_db` and explicitly marks any unverified column/constraint details that still require live `SHOW CREATE TABLE` inspection.

---

## 1. General Database & Migration Facts

- **Database Engine:** MySQL 8
- **Database Name:** `flowback_db`
- **Primary Identifiers:** All primary keys and foreign-key UUID references use `CHAR(36)`.
- **Timestamps:** Timestamps use `DATETIME(3)`.
- **JSON Columns:** `snapshot_json` (`workspace_snapshots`), `response_payload_json` (`sync_operations`), `client_snapshot_json` (`state_conflicts`), and `details_json` (`recovery_events`) use MySQL `JSON`.
- **Flyway History (`flyway_schema_history`):**
  - `V1` — Applied successfully in existing local `flowback_db`, checksum `234119877`.
  - `V2` — Applied successfully in existing local `flowback_db`, checksum `1705787688`.
  - Note: `src/main/resources/db/migration/V1__init_schema.sql` provides the complete 8-table MySQL 8 baseline DDL for fresh deployments (`FLOWBACK_FLYWAY_ENABLED=true`). Existing local `flowback_db` keeps `FLOWBACK_FLYWAY_ENABLED=false` to preserve its existing `V1`/`V2` Flyway history and live data.

---

## 2. Domain Tables (8 Tables)

### 2.1 `users` (Column list confirmed; exact lengths/defaults unverified)
- **Confirmed Columns:** `id`, `email`, `password_hash`, `display_name`, `is_active`, `created_at`, `updated_at`
- **Known Types / Semantics:**
  - `id`: `CHAR(36)` NOT NULL PRIMARY KEY
  - `is_active`: boolean/tinyint active flag
  - `created_at`, `updated_at`: `DATETIME(3)`
- **Unverified Details (Requires `SHOW CREATE TABLE users`):**
  - Exact `VARCHAR` lengths for `email`, `password_hash`, `display_name`
  - Exact nullability and defaults (e.g., `is_active` default)
  - Exact unique constraint name on `email`

### 2.2 `workspaces` (Column list confirmed; exact lengths/nullability unverified)
- **Confirmed Columns:** `id`, `name`, `dashboard_id`, `client_slug`, `current_server_version`, `schema_version`, `created_at`, `updated_at`
- **Important Constraint:** `workspaces` does **NOT** have a `user_id` column. Ownership and membership are stored in `workspace_members`.
- **Known Types / Semantics:**
  - `id`: `CHAR(36)` NOT NULL PRIMARY KEY
  - `current_server_version`, `schema_version`: `INT` version fields
  - `created_at`, `updated_at`: `DATETIME(3)`
- **Unverified Details (Requires `SHOW CREATE TABLE workspaces`):**
  - Exact `VARCHAR` lengths for `name`, `dashboard_id`, `client_slug`
  - Nullability of `dashboard_id` and `client_slug`
  - Unique constraints/indexes (e.g., `client_slug` or `dashboard_id`)

### 2.3 `workspace_members` (Column list confirmed; `role` type/lengths unverified)
- **Confirmed Columns:** `id`, `workspace_id`, `user_id`, `role`, `created_at`
- **Known Relationships & Constraints:**
  - `id`: `CHAR(36)` NOT NULL PRIMARY KEY
  - `workspace_id` -> FK to `workspaces(id)`
  - `user_id` -> FK to `users(id)`
  - `created_at`: `DATETIME(3)`
- **Unverified Details (Requires `SHOW CREATE TABLE workspace_members`):**
  - Exact `role` type (`VARCHAR` vs `ENUM`) and length/values
  - Exact unique key name on `(workspace_id, user_id)` and cascade rules

### 2.4 `device_sessions` (Exact column definitions confirmed)
- **Columns:**
  - `id`: `CHAR(36)` NOT NULL PRIMARY KEY
  - `user_id`: `CHAR(36)` NOT NULL
  - `refresh_token_hash`: `VARCHAR(255)` NULL
  - `previous_refresh_token_hash`: `VARCHAR(255)` NULL
  - `device_label`: `VARCHAR(120)` NULL
  - `last_seen_at`: `DATETIME(3)` NOT NULL
  - `expires_at`: `DATETIME(3)` NOT NULL
  - `revoked_at`: `DATETIME(3)` NULL
  - `revoked_reason`: `VARCHAR(64)` NULL
  - `created_at`: `DATETIME(3)` NOT NULL
- **Foreign Keys:**
  - `user_id` references `users(id)`
- **Unverified Details (Requires `SHOW CREATE TABLE device_sessions`):**
  - Non-unique index names (e.g., on `user_id`, `refresh_token_hash`) and `ON DELETE` cascade behavior

### 2.5 `workspace_snapshots` (Column list confirmed; exact lengths/`reason` type unverified)
- **Confirmed Columns:** `id`, `workspace_id`, `server_version`, `schema_version`, `snapshot_json`, `reason`, `created_by_user_id`, `device_session_id`, `created_at`
- **Known Types & Relationships:**
  - `id`: `CHAR(36)` NOT NULL PRIMARY KEY
  - `workspace_id`: `CHAR(36)` -> FK to `workspaces(id)`
  - `server_version`, `schema_version`: `INT`
  - `snapshot_json`: MySQL `JSON`
  - `created_by_user_id`: `CHAR(36)` -> FK to `users(id)`
  - `device_session_id`: `CHAR(36)` NULL -> optional FK to `device_sessions(id)`
  - `created_at`: `DATETIME(3)`
- **Unverified Details (Requires `SHOW CREATE TABLE workspace_snapshots`):**
  - Exact `reason` type (`VARCHAR` vs `ENUM`) and length
  - Nullability of `created_by_user_id`
  - Exact unique constraint name on `(workspace_id, server_version)`

### 2.6 `sync_operations` (Column list confirmed; exact lengths/`outcome` type unverified)
- **Confirmed Columns:** `id`, `workspace_id`, `idempotency_key`, `user_id`, `device_session_id`, `base_server_version`, `local_revision`, `resulting_server_version`, `snapshot_id`, `outcome`, `response_status`, `response_payload_json`, `created_at`
- **Known Types & Relationships:**
  - `id`: `CHAR(36)` NOT NULL PRIMARY KEY
  - `workspace_id`: `CHAR(36)` -> FK to `workspaces(id)`
  - `user_id`: `CHAR(36)` -> FK to `users(id)`
  - `device_session_id`: `CHAR(36)` NULL -> optional FK to `device_sessions(id)`
  - `base_server_version`, `local_revision`, `resulting_server_version`, `response_status`: `INT`
  - `snapshot_id`: `CHAR(36)` NULL -> optional FK to `workspace_snapshots(id)`
  - `response_payload_json`: MySQL `JSON`
  - `created_at`: `DATETIME(3)`
- **Unverified Details (Requires `SHOW CREATE TABLE sync_operations`):**
  - Exact `VARCHAR` length for `idempotency_key` and type/length of `outcome` (`VARCHAR` vs `ENUM`)
  - Exact nullability of `base_server_version`, `local_revision`, `resulting_server_version`, `response_status`, `response_payload_json`
  - Exact unique constraint name on `(workspace_id, idempotency_key)`

### 2.7 `state_conflicts` (All 13 columns confirmed; exact enum/nullability unverified)
- **Confirmed Columns:** `id`, `workspace_id`, `sync_operation_id`, `base_server_version`, `server_version`, `server_snapshot_id`, `client_snapshot_json`, `status`, `resolution_strategy`, `resolved_snapshot_id`, `resolved_by_user_id`, `created_at`, `resolved_at`
- **Known Types & Relationships:**
  - `id`: `CHAR(36)` NOT NULL PRIMARY KEY
  - `workspace_id`: `CHAR(36)` -> FK to `workspaces(id)`
  - `sync_operation_id`: `CHAR(36)` -> FK to `sync_operations(id)`
  - `base_server_version`, `server_version`: `INT`
  - `server_snapshot_id`: `CHAR(36)` -> FK to `workspace_snapshots(id)`
  - `client_snapshot_json`: MySQL `JSON`
  - `resolved_snapshot_id`: `CHAR(36)` NULL -> optional FK to `workspace_snapshots(id)`
  - `resolved_by_user_id`: `CHAR(36)` NULL -> optional FK to `users(id)`
  - `created_at`, `resolved_at`: `DATETIME(3)`
- **Unverified Details (Requires `SHOW CREATE TABLE state_conflicts`):**
  - Exact types/lengths for `status` and `resolution_strategy` (`VARCHAR` vs `ENUM`)
  - Exact nullability of `sync_operation_id`, `base_server_version`, `server_snapshot_id`, `resolution_strategy`, `resolved_snapshot_id`, `resolved_by_user_id`, `resolved_at`

### 2.8 `recovery_events` (Exact column definitions confirmed)
- **Columns:**
  - `id`: `CHAR(36)` NOT NULL PRIMARY KEY
  - `workspace_id`: `CHAR(36)` NOT NULL
  - `actor_user_id`: `CHAR(36)` NOT NULL
  - `device_session_id`: `CHAR(36)` NULL
  - `event_type`: `VARCHAR(32)` NOT NULL
  - `source_snapshot_id`: `CHAR(36)` NULL
  - `target_snapshot_id`: `CHAR(36)` NULL
  - `details_json`: `JSON` NULL
  - `created_at`: `DATETIME(3)` NOT NULL
- **Foreign Keys:**
  - `workspace_id` references `workspaces(id)`
  - `actor_user_id` references `users(id)`
  - `device_session_id` references `device_sessions(id)`
  - `source_snapshot_id` references `workspace_snapshots(id)`
  - `target_snapshot_id` references `workspace_snapshots(id)`
- **Unverified Details (Requires `SHOW CREATE TABLE recovery_events`):**
  - Non-unique index names and `ON DELETE` cascade/set-null actions

# FlowBack Backend

Spring Boot (Java 25 + Maven) backend for FlowBack.

## Required Environment Variables

Configure MySQL and JWT security via environment variables (see `.env.example`):

- `DB_URL` (defaults to `jdbc:mysql://localhost:3306/flowback_db?serverTimezone=UTC`)
- `DB_USERNAME`
- `DB_PASSWORD`
- `FLOWBACK_FLYWAY_ENABLED` (defaults to `false`)
- `FLOWBACK_CORS_ALLOWED_ORIGINS` (defaults to `http://localhost:5173`)
- `FLOWBACK_JWT_SECRET` (**required**, minimum 32 bytes / 256 bits)
- `FLOWBACK_JWT_ISSUER` (defaults to `flowback-api`)
- `FLOWBACK_JWT_ACCESS_TTL_SECONDS` (defaults to `900`, 15 minutes)
- `FLOWBACK_REFRESH_TTL_SECONDS` (defaults to `2592000`, 30 days)

### Generating a Strong JWT Secret

PowerShell (cryptographically secure):

```powershell
$bytes = New-Object byte[] 32
[System.Security.Cryptography.RandomNumberGenerator]::Fill($bytes)
[Convert]::ToBase64String($bytes)
```

OpenSSL:

```bash
openssl rand -base64 32
```

### Setting Environment Variables in PowerShell

Before starting the backend, configure the required environment variables in your PowerShell session:

```powershell
$env:DB_URL = "jdbc:mysql://localhost:3306/flowback_db?serverTimezone=UTC"
$env:DB_USERNAME = "your_mysql_username"
$env:DB_PASSWORD = "your_mysql_password"
$env:FLOWBACK_JWT_SECRET = "paste_your_generated_256_bit_secret"
$env:FLOWBACK_FLYWAY_ENABLED = "true"
```

- `FLOWBACK_JWT_SECRET` must be a cryptographically secure generated secret of at least 256 bits (32 bytes); see [Generating a Strong JWT Secret](#generating-a-strong-jwt-secret) above.
- These environment variables apply only to the current PowerShell session.
- Never commit real database credentials or JWT secrets to GitHub.
- Deployment platforms require their own separate environment-variable configuration when deploying the backend.

## Local Commands

```powershell
mvn.cmd clean compile
mvn.cmd test
mvn.cmd spring-boot:run
```

## Endpoints

### Health & Authentication
- `GET /api/v1/health` (public)
- `POST /api/v1/auth/register` (public)
- `POST /api/v1/auth/login` (public)
- `POST /api/v1/auth/refresh` (public)
- `POST /api/v1/auth/logout` (authenticated)
- `GET /api/v1/auth/me` (authenticated)

### Workspaces & Snapshots
- `POST /api/v1/workspaces` (authenticated)
- `GET /api/v1/workspaces` (authenticated, paginated)
- `GET /api/v1/workspaces/{workspaceId}` (authenticated, OWNER/EDITOR/VIEWER)
- `PUT /api/v1/workspaces/{workspaceId}` (authenticated, OWNER/EDITOR)
- `DELETE /api/v1/workspaces/{workspaceId}` (authenticated, OWNER)
- `POST /api/v1/workspaces/{workspaceId}/snapshots` (authenticated, OWNER/EDITOR)
- `GET /api/v1/workspaces/{workspaceId}/snapshots` (authenticated, paginated, OWNER/EDITOR/VIEWER)
- `GET /api/v1/workspaces/{workspaceId}/snapshots/latest` (authenticated, OWNER/EDITOR/VIEWER)
- `GET /api/v1/workspaces/{workspaceId}/snapshots/version/{version}` (authenticated, OWNER/EDITOR/VIEWER)
- `GET /api/v1/workspaces/{workspaceId}/snapshots/{snapshotId}` (authenticated, OWNER/EDITOR/VIEWER)

### Synchronization, Conflict Resolution & Recovery History
- `POST /api/v1/workspaces/{workspaceId}/sync` (authenticated, OWNER/EDITOR)
- `GET /api/v1/workspaces/{workspaceId}/conflicts` (authenticated, paginated, optional `status=OPEN|RESOLVED`, OWNER/EDITOR/VIEWER)
- `GET /api/v1/workspaces/{workspaceId}/conflicts/{conflictId}` (authenticated, OWNER/EDITOR/VIEWER)
- `POST /api/v1/workspaces/{workspaceId}/conflicts/{conflictId}/resolve` (authenticated, OWNER/EDITOR)
- `GET /api/v1/workspaces/{workspaceId}/recovery-events` (authenticated, paginated, newest-first, OWNER/EDITOR/VIEWER)

---

## Synchronization Workflow

1. **Pessimistic Locking & Idempotency:** `POST /api/v1/workspaces/{workspaceId}/sync` acquires a pessimistic write lock (`SELECT ... FOR UPDATE`) on the workspace row, checks `OWNER`/`EDITOR` membership, and checks `(workspace_id, idempotency_key)` in `sync_operations`.
2. **Idempotent Replay:** If the same `idempotencyKey` is sent again with the same `baseServerVersion`, `localRevision`, `schemaVersion`, and `snapshotJson`, the server returns the original stored `SyncResponse` (including HTTP `200` or `409`). If the same key is reused with a different payload, the server rejects it with `409 Conflict`.
3. **Version Match (`baseServerVersion == currentServerVersion`):**
   - Creates a new `workspace_snapshots` row (`serverVersion = max + 1`), updates `workspaces.current_server_version`, records `sync_operations` with `outcome = SUCCESS` and `response_status = 200`, and records a `SYNC_SUCCESS` row in `recovery_events`.
4. **Conflict Detection (`baseServerVersion != currentServerVersion`):**
   - Preserves the current server snapshot untouched, inserts an `OPEN` row in `state_conflicts` containing `client_snapshot_json` and `server_snapshot_id`, records `sync_operations` with `outcome = CONFLICT` and `response_status = 409`, records `SYNC_CONFLICT` in `recovery_events`, and returns HTTP `409` with both versions.

### Sync Request Example

```json
{
  "idempotencyKey": "device-a-rev-5",
  "baseServerVersion": 1,
  "localRevision": 5,
  "schemaVersion": 1,
  "snapshotJson": {
    "dashboard": "business-analyst",
    "activePage": "overview",
    "unsavedWork": {
      "notes": "Updated from another device"
    }
  }
}
```

### Sync Success Response (`200 OK`)

```json
{
  "syncOperationId": "c1f1a2b3-...",
  "workspaceId": "a1b2c3d4-...",
  "idempotencyKey": "device-a-rev-5",
  "outcome": "SUCCESS",
  "responseStatus": 200,
  "baseServerVersion": 1,
  "localRevision": 5,
  "resultingServerVersion": 2,
  "schemaVersion": 1,
  "snapshotId": "e9d8c7b6-...",
  "snapshot": {
    "id": "e9d8c7b6-...",
    "workspaceId": "a1b2c3d4-...",
    "serverVersion": 2,
    "schemaVersion": 1,
    "snapshotJson": { "dashboard": "business-analyst", "activePage": "overview", "unsavedWork": { "notes": "Updated from another device" } },
    "reason": "sync",
    "createdByUserId": "11111111-...",
    "deviceSessionId": "22222222-...",
    "createdAt": "2026-12-01T22:05:00"
  },
  "conflict": null,
  "createdAt": "2026-12-01T22:05:00"
}
```

### Sync Conflict Response (`409 Conflict`)

```json
{
  "syncOperationId": "f4a5b6c7-...",
  "workspaceId": "a1b2c3d4-...",
  "idempotencyKey": "device-b-rev-2",
  "outcome": "CONFLICT",
  "responseStatus": 409,
  "baseServerVersion": 1,
  "localRevision": 2,
  "resultingServerVersion": 2,
  "schemaVersion": 1,
  "snapshotId": "e9d8c7b6-...",
  "snapshot": null,
  "conflict": {
    "id": "99887766-...",
    "workspaceId": "a1b2c3d4-...",
    "syncOperationId": "f4a5b6c7-...",
    "baseServerVersion": 1,
    "serverVersion": 2,
    "serverSnapshotId": "e9d8c7b6-...",
    "serverSnapshotJson": { "dashboard": "business-analyst" },
    "clientSnapshotJson": { "notes": "Offline edit" },
    "status": "OPEN",
    "resolutionStrategy": null,
    "resolvedSnapshotId": null,
    "resolvedByUserId": null,
    "createdAt": "2026-12-01T22:06:00",
    "resolvedAt": null
  },
  "createdAt": "2026-12-01T22:06:00"
}
```

---

## Conflict Resolution Strategies (`POST /api/v1/workspaces/{workspaceId}/conflicts/{conflictId}/resolve`)

- `KEEP_SERVER`: Marks the conflict `RESOLVED` pointing to the authoritative server snapshot without creating a duplicate snapshot.
- `KEEP_CLIENT`: Creates a new server snapshot (`serverVersion + 1`) from `client_snapshot_json`, advances `workspaces.current_server_version`, and marks the conflict `RESOLVED`.
- `MERGE`: Accepts `mergedSnapshotJson` (validated JSON object), creates a new server snapshot (`serverVersion + 1`), advances `workspaces.current_server_version`, and marks the conflict `RESOLVED`.

### Resolve Request Examples

```json
{ "strategy": "KEEP_CLIENT" }
```

```json
{
  "strategy": "MERGE",
  "schemaVersion": 1,
  "mergedSnapshotJson": {
    "dashboard": "business-analyst",
    "unsavedWork": { "notes": "Merged from both devices" }
  }
}
```

---

## Recovery Event History (`GET /api/v1/workspaces/{workspaceId}/recovery-events?page=0&size=20`)

Returns paginated workspace recovery events newest-first (`SYNC_SUCCESS`, `SYNC_CONFLICT`, `CONFLICT_RESOLVED`) with structured `detailsJson`.

---

## Standard Error Response (`400`, `401`, `403`, `404`, `409`)

```json
{
  "status": 409,
  "error": "Conflict",
  "message": "Idempotency key was already used with a different sync payload",
  "path": "/api/v1/workspaces/a1b2c3d4-.../sync",
  "timestamp": "2026-12-01T16:37:00Z",
  "validationErrors": null
}
```

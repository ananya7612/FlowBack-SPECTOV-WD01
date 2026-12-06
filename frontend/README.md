# FlowBack — Workspace State Persistence & Recovery (SPECTOV WD-01)

FlowBack is an offline-first workspace persistence, snapshot versioning, and cross-device recovery web application built with **React + TypeScript + Vite**, **Zustand + IndexedDB**, and a **Spring Boot + MySQL** backend.

---

## Architecture Overview

- **Frontend (`frontend/`)**:
  - **UI & Routing**: React 19, TypeScript, Tailwind CSS v4, React Router v7, Recharts, Lucide React
  - **Local-First State (`frontend/src/store/`)**:
    - `authStore.ts` — JWT access/refresh session lifecycle, offline cached login preservation, and atomic storage scope switching
    - `indexedDbStorage.ts` — Account-scoped IndexedDB persistence (`<key>:user:<userId>` / `<key>:guest`) via `idb`, with legacy unscoped record quarantine
    - `workspaceStore.ts` — Workspace catalog, optimistic/offline pending creation, `OWNER`/`EDITOR`/`VIEWER` permission checks, and deletion cleanup
    - `workspaceStateStore.ts` — Debounced workspace sessions (analytics period, Analyst Notes, scroll position), manual & pre-restore safety snapshots, paginated snapshot/recovery history, and offline version lookup fallback
    - `syncQueueStore.ts` — Deduplicated offline operation queue (`CREATE_WORKSPACE`, `CREATE_SNAPSHOT`, `SYNC_STATE`) and open conflict store
  - **Synchronization Engine (`frontend/src/services/syncEngine.ts`)**:
    - Replays queued offline operations sequentially when online or tab visibility resumes
    - Enforces auth-epoch & deleted-workspace guards so stale in-flight requests never mutate another account or resurrect deleted workspaces
    - Detects optimistic-locking version conflicts (`409 CONFLICT`) and supports `KEEP_SERVER`, `KEEP_CLIENT`, and `MERGE` conflict resolution
- **Backend (`backend/`)**:
  - **Spring Boot 4 (Java 25)** + Spring Security JWT + Spring Data JPA + Flyway + MySQL
  - Provides authentication (`/api/v1/auth/*`), workspace CRUD & role checks (`/api/v1/workspaces/*`), snapshot versioning (`/snapshots/*`), idempotent state sync (`/sync`), conflict resolution (`/conflicts/*`), and paginated recovery event history (`/recovery-events`).

---

## Tech Stack

| Layer | Technologies |
| --- | --- |
| **Frontend** | React 19, TypeScript, Vite, Tailwind CSS v4, Zustand, `idb` (IndexedDB), React Router, Recharts, Lucide Icons |
| **Frontend Testing & Quality** | Vitest, React Testing Library, `fake-indexeddb`, JSDOM, ESLint, `tsc` |
| **Backend** | Java 25, Spring Boot 4.2.0, Spring Security, Spring Data JPA, Flyway, JJWT |
| **Database** | MySQL 8+ (`flowback_db`, managed via Flyway migration `V1__init_schema.sql`) |

---

## Setup Instructions

### Prerequisites

- **Node.js** 20+ and **npm**
- **Java 25** and Maven (`mvn.cmd` / `mvnw` — see `backend/`)
- **MySQL 8+** running locally (for cloud sync mode)

### 1. Database Setup

Create the MySQL database and grant access to your local database user (replace placeholders with your own local credentials):

```sql
CREATE DATABASE IF NOT EXISTS flowback_db
  CHARACTER SET utf8mb4
  COLLATE utf8mb4_unicode_ci;
```

Flyway migration `backend/src/main/resources/db/migration/V1__init_schema.sql` initializes the schema when `FLOWBACK_FLYWAY_ENABLED=true`.

### 2. Environment Configuration

Never commit real secrets or database passwords. Use the provided example files:

#### Backend (`backend/.env.example`)
Set these environment variables in your shell before launching Spring Boot:

| Variable | Description | Example / Default |
| --- | --- | --- |
| `DB_URL` | MySQL JDBC URL | `jdbc:mysql://localhost:3306/flowback_db?serverTimezone=UTC` |
| `DB_USERNAME` | MySQL username | `<your_mysql_username>` |
| `DB_PASSWORD` | MySQL password | `<your_mysql_password>` |
| `FLOWBACK_FLYWAY_ENABLED` | Enable Flyway migrations on startup | `true` (first run) / `false` |
| `SERVER_PORT` | Backend HTTP port | `8080` |
| `FLOWBACK_CORS_ALLOWED_ORIGINS` | Allowed frontend origin | `http://localhost:5173` |
| `FLOWBACK_JWT_SECRET` | Base64 256-bit (32+ byte) JWT signing secret | `<generated_256_bit_secret>` |
| `FLOWBACK_JWT_ISSUER` | JWT issuer claim | `flowback-api` |
| `FLOWBACK_JWT_ACCESS_TTL_SECONDS` | Access token lifetime (seconds) | `900` |
| `FLOWBACK_REFRESH_TTL_SECONDS` | Refresh token lifetime (seconds) | `2592000` |

Generate a secure JWT secret locally:

```powershell
# PowerShell
$bytes = New-Object byte[] 32
[System.Security.Cryptography.RandomNumberGenerator]::Fill($bytes)
[Convert]::ToBase64String($bytes)
```

```bash
# OpenSSL
openssl rand -base64 32
```

#### Frontend (`frontend/.env.example`)

| Variable | Description | Default |
| --- | --- | --- |
| `VITE_API_BASE_URL` | API base path used by `src/api/client.ts` | `/api` |
| `VITE_BACKEND_ORIGIN` | Vite dev server proxy target for `/api` | `http://localhost:8080` |

---

## Commands

### Frontend (`cd frontend`)

```bash
npm install          # Install dependencies
npm run dev          # Start Vite dev server at http://localhost:5173
npm run build        # TypeScript project build + Vite production bundle
npm run lint         # Run ESLint across src/
npm test             # Run Vitest unit & integration test suite
npx tsc -p tsconfig.app.json --noEmit
npx tsc -p tsconfig.node.json --noEmit
```

### Backend (`cd backend`)

```powershell
mvn.cmd clean compile
mvn.cmd test
mvn.cmd spring-boot:run
```

---

## Key Features

- **Account-Scoped Offline Persistence**: Authenticated user data is partitioned in IndexedDB by user ID (`:user:<id>`), isolating sessions, snapshots, and sync queues across accounts on the same browser.
- **Automatic Offline Queue & Reconnect Sync**: Edits, workspace creations, and pre-restore safety backups queue safely in IndexedDB when offline and automatically replay in dependency order on reconnect.
- **Cross-Device Clean-State Sync & Conflict Detection**: Clean local sessions refresh cleanly when another device updates server state; concurrent dirty edits preserve their `baseServerVersion` to trigger `409 CONFLICT` resolution (`Keep Server`, `Keep Local`, or `Merge & Save`).
- **Snapshot Versioning & Recovery Timeline**: Debounced Analyst Notes, analytics period selection, scroll-position restoration, pre-restore safety backups, paginated snapshot history, version lookup (with live server vs. cached offline fallback indication), and paginated Recovery Event History (`SYNC_SUCCESS`, `SYNC_CONFLICT`, `CONFLICT_RESOLVED`).
- **Role-Based Permissions**: Enforces `OWNER`, `EDITOR`, and `VIEWER` capabilities across UI controls and store actions.
- **Responsive & Accessible UI**: Mobile navigation drawer, live sync/conflict notifications popover, keyboard-accessible modal dialogs (`role="dialog"`, focus trapping, `Escape` dismissal, focus restoration), and `aria-live` save status announcements.

---

## Demo Instructions

1. Start the backend (`mvn.cmd spring-boot:run` in `backend/`) and frontend (`npm run dev` in `frontend/`), then open `http://localhost:5173`.
2. **Sign Up / Sign In**: Create an account on `/register` (or sign in on `/login`) to activate cloud-synced workspaces.
3. **Explore Offline Resilience**:
   - Open a workspace, change the analytics period (`Last 3 / 6 / 12 months`), type Analyst Notes, and scroll down.
   - Simulate offline mode in browser DevTools (**Network -> Offline**), edit notes, and click **Save Snapshot** — verify status updates to pending sync and alerts appear in the Topbar notifications popover.
   - Re-enable network access and click **Sync Now** (or wait for auto-sync) to see the workspace version increment and new entries appear in **Recovery Event History**.
4. **Demo vs. Sample Analytics**: Revenue charts and regional sales tables use a sample preview dataset keyed to the selected analytics period, while your period, notes, scroll position, snapshots, conflicts, and recovery events reflect live persisted state.

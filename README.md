# FlowBack — Offline-First Workspace Persistence & Recovery (SPECTOV WD-01)

> **Never lose your place.** FlowBack is an offline-first workspace state persistence, snapshot versioning, and conflict-safe cross-device recovery platform built with **React + TypeScript + Vite**, **Zustand + IndexedDB**, and **Spring Boot + MySQL**.

---

## Problem & Solution (SPECTOV WD-01)

### The Problem
Analysts and editors frequently lose in-progress work (filters, notes, scroll position, and draft analyses) when browser tabs reload, connections drop mid-edit, or multiple sessions modify the same workspace concurrently.

### The FlowBack Solution
FlowBack persists workspace state locally in **account-scoped IndexedDB** (`flowback-storage`), queues offline mutations in dependency order (`CREATE_WORKSPACE` -> `CREATE_SNAPSHOT` -> `SYNC_STATE`), synchronizes idempotently against **MySQL 8** when connectivity resumes, detects stale-version collisions (`409 CONFLICT`), and walks users through **Keep Server**, **Keep Local**, or **Merge & Save** resolution with an auditable **Recovery Event History**.

---

## Key Features & Workflows

- **Account-Scoped Offline Persistence:** Every user's workspaces, active sessions, snapshots, and sync queue are stored under isolated IndexedDB partitions (`:user:<userId>` / `:guest`), with safe legacy quarantine and clean account switching.
- **Debounced Local Autosave & Scroll Restoration:** Analytics period, Analyst Notes, and viewport scroll position persist locally while offline and restore cleanly across reloads.
- **Manual & Pre-Restore Safety Snapshots:** Create manual snapshots online or offline (with UI **Retry Sync** recovery), inspect snapshot JSON by ID or version number (with cached offline fallback), and restore older snapshots after saving a pre-restore safety backup.
- **Idempotent Sync & Dependency Queueing:** Offline creations, snapshots, and state edits replay automatically on reconnect or tab focus in strict dependency order without duplicating snapshots or overwriting concurrent server updates.
- **3-Strategy Sync Conflict Resolution:** Version mismatches trigger `409 CONFLICT` with side-by-side server/local comparison, editor protection while open, and **Keep Server**, **Keep Local**, or **Merge & Save** resolution.
- **Recovery Event History:** Paginated newest-first audit trail (`SYNC_SUCCESS`, `SYNC_CONFLICT`, `CONFLICT_RESOLVED`).
- **Role-Based Access Control:** Enforces `OWNER`, `EDITOR`, and `VIEWER` permissions on both backend endpoints and frontend UI/stores.
- **Responsive & Accessible UI:** Sticky desktop sidebar, mobile navigation drawer (`Escape` + backdrop dismissal), mobile/desktop workspace search, accessible focus-trapped modals, and `aria-live` save status announcements.

---

## Architecture & Technology Stack

```
Browser (React 19 + Vite + Zustand)
  ├── Local Store Partitioning (IndexedDB via idb: flowback-storage)
  ├── Sync Engine (dependency-ordered queue, backoff/retry, auth-epoch guard)
  └── REST Client (Bearer JWT + single-flight refresh rotation)
          │
          ▼  HTTPS / JSON (/api/v1/*)
Spring Boot 4.2 Backend (Java 25 + Spring Security + JPA + Flyway)
  ├── Auth & Device Sessions (BCrypt + HS256 JWT + SHA-256 refresh hash rotation)
  ├── Workspace, Snapshot, Sync & Conflict Services (SELECT ... FOR UPDATE + idempotency keys)
  └── MySQL 8 (8-table relational + JSON schema: V1__init_schema.sql)
```

| Layer | Technologies |
| --- | --- |
| **Frontend** | React 19, TypeScript 6, Vite 8 (Rolldown vendor chunking), Tailwind CSS v4, React Router v7, Zustand 5, `idb` 8, Recharts, Lucide React |
| **Frontend Testing & Quality** | Vitest, React Testing Library, `fake-indexeddb`, JSDOM, ESLint, `tsc -b` |
| **Backend** | Java 25, Spring Boot 4.2.0, Spring Security, Spring Data JPA / Hibernate, Flyway, JJWT 0.13.0 |
| **Database** | MySQL 8 (`flowback_db`, schema in `backend/src/main/resources/db/migration/V1__init_schema.sql`) |
| **Packaging / Hosting** | Multi-stage `backend/Dockerfile`, static SPA rewrites (`frontend/public/_redirects`, `frontend/vercel.json`) |

---

## Local Setup Instructions

### Prerequisites
- **Node.js** 20+ and **npm**
- **Java 25** and **Maven** (`mvn` / `mvn.cmd`)
- **MySQL 8+**

### 1. Create MySQL Database

```sql
CREATE DATABASE IF NOT EXISTS flowback_db
  CHARACTER SET utf8mb4
  COLLATE utf8mb4_unicode_ci;
```

On a fresh database, set `FLOWBACK_FLYWAY_ENABLED=true` so Flyway executes `backend/src/main/resources/db/migration/V1__init_schema.sql`. (If running against an already-initialized database that manages migrations separately, set `FLOWBACK_FLYWAY_ENABLED=false`.)

### 2. Configure Environment Variables

Never commit real secrets, `.env` files, or credentials. Reference templates are in `backend/.env.example` and `frontend/.env.example`.

#### Backend Environment Variable Names (`backend/`)
- `DB_URL` — JDBC URL for MySQL 8 (default: `jdbc:mysql://localhost:3306/flowback_db?serverTimezone=UTC`)
- `DB_USERNAME` — MySQL username
- `DB_PASSWORD` — MySQL password
- `FLOWBACK_FLYWAY_ENABLED` — `true` on fresh database initialization, `false` otherwise
- `PORT` / `SERVER_PORT` — Backend listen port (prefers hosting platform `PORT`, then `SERVER_PORT`, default `8080`)
- `FLOWBACK_CORS_ALLOWED_ORIGINS` — Comma-separated allowed frontend origin(s) (default: `http://localhost:5173`)
- `FLOWBACK_JWT_SECRET` — **Required** Base64 secret of at least 32 bytes / 256 bits
- `FLOWBACK_JWT_ISSUER` — JWT `iss` claim (default: `flowback-api`)
- `FLOWBACK_JWT_ACCESS_TTL_SECONDS` — Access token TTL in seconds (default: `900`)
- `FLOWBACK_REFRESH_TTL_SECONDS` — Refresh token TTL in seconds (default: `2592000`)

#### Frontend Environment Variable Names (`frontend/`)
- `VITE_API_BASE_URL` — Public API base URL baked at build time (default `/api`)
- `VITE_BACKEND_ORIGIN` — Vite dev proxy target for `/api` in local development (default `http://localhost:8080`)

### 3. Run Locally

```powershell
# Terminal 1 — Backend
cd backend
mvn.cmd spring-boot:run

# Terminal 2 — Frontend
cd frontend
npm install
npm run dev
```

Open `http://localhost:5173`. See [backend/README.md](backend/README.md) and [frontend/README.md](frontend/README.md) for detailed API docs and store architecture.

---

## Testing & Build Commands

### Frontend (`cd frontend`)
```bash
npm test          # Vitest unit & integration test suite
npm run lint      # ESLint check across src/
npm run build     # TypeScript build + Vite production bundle (dist/)
```

### Backend (`cd backend`)
```powershell
mvn.cmd test              # JUnit + Spring MockMvc test suite
mvn.cmd clean package     # Compile, test, and package production JAR
```

---

## Demo Walkthrough

1. **Register & Sign In:** Open `/register` to create an account (or sign in at `/login`) and load your Dashboard (`/`).
2. **Workspace State Persistence, Analyst Notes & Scroll Restoration:** Create or open a workspace, switch the analytics period (`Last 3 / 6 / 12 months`), write Analyst Notes, and scroll down. Changes are debounced and persisted to local IndexedDB (`flowback-storage`) and synced to MySQL; reloading or returning restores your notes, selected period, and scroll position.
3. **Snapshot Creation & Restoration:** Click **Save Snapshot** to capture a point-in-time state, inspect versions in the **Recovery Timeline** (or look up by version number with **Find**), and click **Restore** on an earlier version to automatically save a pre-restore safety backup before applying the restored state.
4. **Offline Editing & Automatic Reconnect Sync:** Switch browser DevTools **Network -> Offline**, edit Analyst Notes, and click **Save Snapshot**. Changes persist safely in IndexedDB with **Pending Sync** indicators on the workspace and Dashboard, then replay automatically in dependency order (`CREATE_WORKSPACE` -> `CREATE_SNAPSHOT` -> `SYNC_STATE`) once connectivity returns.
5. **Conflict Resolution Strategies:** When a `409 CONFLICT` is detected against a newer server version, FlowBack locks the editor to prevent accidental overwrites and lets you resolve via **Keep Server**, **Keep Local**, or **Merge & Save**.
6. **Recovery Event History:** Review the paginated newest-first audit trail (`SYNC_SUCCESS`, `SYNC_CONFLICT`, `CONFLICT_RESOLVED`) directly inside the workspace recovery panel.

> **Sample Analytics Data Notice:** Revenue charts, KPI metrics, and regional sales tables rendered in the analytics preview use static **sample demonstration data** keyed to the selected period, not real business records. Only workspace metadata, period selection, Analyst Notes, scroll position, snapshots, conflicts, and recovery events are persisted as live user data.

---

## Project Screenshots

![FlowBack Dashboard](screenshots/01-dashboard.png)

*Dashboard overview displaying workspace cards, summary statistics, pending sync status, and workspace search.*

![Workspace Analytics](screenshots/02-workspace-analytics.png)

*Workspace analytics view showing sample demonstration charts alongside active sync and server-version indicators.*

![Analyst Notes and Recovery Timeline](screenshots/03-analyst-notes-recovery-timeline.png)

*Analyst Notes editor, scroll-aware workspace persistence, snapshot creation, and versioned Recovery Timeline.*

![Recovery Event History](screenshots/04-recovery-event-history.png)

*Paginated Recovery Event History audit log tracking synchronization, conflict detection, and resolution events.*

---

## Repository & Deployment Status

- **GitHub Repository:** https://github.com/ananya7612/FlowBack-SPECTOV-WD01
- **Deployment Status:** Production deployment is not currently available. FlowBack is configured and verified for local development and containerized/static-host deployment preparation (`backend/Dockerfile`, `frontend/public/_redirects`, `frontend/vercel.json`) without live hosted URLs.


---

## Final Verification Results (7 December 2026)

### Automated checks

| Check | Result |
| --- | --- |
| Frontend tests | **114 passed** across 9 test files |
| Backend tests | **63 passed** |
| Total automated tests | **177 passed, 0 failures, 0 errors** |
| Frontend lint | Passed |
| Frontend production build | Passed |
| Backend Maven test build | Passed |
| Gitleaks | No secrets detected in the working tree or local Git history at the time of the scan |

### Manual browser checks

Manually checked in Chrome and Edge:

- **State restoration:** Changed chart selection, region, Analyst Notes and a pending workflow action; refreshed and confirmed the tested state returned.
- **Cross-browser synchronization:** Changes made in Chrome appeared in Edge and vice versa without manually refreshing the receiving session.
- **Conflict resolution:** **Keep Server** and **Merge & Save** were manually exercised and confirmed. The **Keep Local** button flow has not yet been independently confirmed.
- **Device-session revocation:** Revoked another active session; the revoked browser was redirected to sign-in.
- **Account isolation:** A separate test account could not see or open the first account's workspace, including through a direct workspace URL.

These results describe local verification only. **FlowBack is not publicly deployed at this time.** Manual checks cover the specific flows listed, not every possible state or device combination.

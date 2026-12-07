import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import {
    render,
    screen,
    fireEvent,
    waitFor,
    within,
    act,
} from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { openDB } from 'idb'
import LoginPage from '../pages/LoginPage'
import Dashboard from '../pages/Dashboard'
import WorkspacePage from '../pages/WorkspacePage'
import {
    ProtectedRoute,
    PublicOnlyRoute,
} from '../components/auth/ProtectedRoute'
import { useAuthStore, AUTH_STORAGE_KEY } from '../store/authStore'
import {
    useWorkspaceStore,
    WORKSPACES_STORAGE_KEY,
} from '../store/workspaceStore'
import {
    useWorkspaceStateStore,
    STATE_ENGINE_STORAGE_KEY,
} from '../store/workspaceStateStore'
import {
    useSyncQueueStore,
    SYNC_QUEUE_STORAGE_KEY,
} from '../store/syncQueueStore'
import {
    useNavigationStore,
    NAVIGATION_STORAGE_KEY,
} from '../store/navigationStore'
import { useStorageStatusStore } from '../store/storageStatusStore'
import {
    flushPendingStorageOperations,
    getScopedStorageKey,
    resetDbConnectionForTests,
    resetStorageScopeForTests,
} from '../store/indexedDbStorage'
import { resetApiClientForTests } from '../api/client'
import {
    flushSyncQueue,
    resetSyncEngineForTests,
} from '../services/syncEngine'
import type { AuthResponse, UserResponse, WorkspaceResponse } from '../api/types'

const userA: UserResponse = {
    id: 'aaaa1111-1111-1111-1111-111111111111',
    email: 'alice@flowback.dev',
    displayName: 'Alice Account',
    active: true,
    createdAt: '2026-12-01T10:00:00',
    updatedAt: '2026-12-01T10:00:00',
}

const authA: AuthResponse = {
    accessToken: 'token-alice',
    refreshToken: 'refresh-alice',
    tokenType: 'Bearer',
    expiresIn: 900,
    sessionId: 'aaaa2222-2222-2222-2222-222222222222',
    user: userA,
}

const userB: UserResponse = {
    id: 'bbbb1111-1111-1111-1111-111111111111',
    email: 'bob@flowback.dev',
    displayName: 'Bob Account',
    active: true,
    createdAt: '2026-12-01T10:00:00',
    updatedAt: '2026-12-01T10:00:00',
}

const authB: AuthResponse = {
    accessToken: 'token-bob',
    refreshToken: 'refresh-bob',
    tokenType: 'Bearer',
    expiresIn: 900,
    sessionId: 'bbbb2222-2222-2222-2222-222222222222',
    user: userB,
}

function jsonResponse(body: unknown, status = 200): Response {
    return new Response(JSON.stringify(body), {
        status,
        headers: { 'Content-Type': 'application/json' },
    })
}

function setNavigatorOnline(online: boolean) {
    Object.defineProperty(window.navigator, 'onLine', {
        configurable: true,
        value: online,
    })
}

function renderRoutedApp(initialEntries: string[]) {
    return render(
        <MemoryRouter initialEntries={initialEntries}>
            <Routes>
                <Route element={<PublicOnlyRoute />}>
                    <Route path="/login" element={<LoginPage />} />
                </Route>
                <Route element={<ProtectedRoute />}>
                    <Route path="/" element={<Dashboard />} />
                    <Route path="/workspace/:id" element={<WorkspacePage />} />
                </Route>
            </Routes>
        </MemoryRouter>
    )
}

async function clearTestIndexedDb() {
    await flushPendingStorageOperations()
    await resetDbConnectionForTests()
    const db = await openDB('flowback-storage', 1, {
        upgrade(database) {
            if (!database.objectStoreNames.contains('zustand')) {
                database.createObjectStore('zustand')
            }
        },
    })
    await db.clear('zustand')
    db.close()
}

describe('Cross-account local data isolation & legacy quarantine', () => {
    const fetchMock = vi.fn<typeof fetch>()

    beforeEach(async () => {
        resetApiClientForTests()
        resetSyncEngineForTests()
        setNavigatorOnline(true)
        window.localStorage.removeItem(AUTH_STORAGE_KEY)
        fetchMock.mockReset()
        vi.stubGlobal('fetch', fetchMock)

        useAuthStore.setState((state) => ({
            accessToken: null,
            refreshToken: null,
            sessionId: null,
            user: null,
            isAuthenticated: false,
            isBootstrapping: false,
            hasBootstrapped: true,
            authEpoch: state.authEpoch + 1,
            isSubmitting: false,
            authError: null,
            validationErrors: null,
        }))

        useWorkspaceStore.getState().resetForAccountTransition()
        useWorkspaceStateStore.getState().resetForAccountTransition()
        useSyncQueueStore.getState().resetForAccountTransition()
        useNavigationStore.getState().resetForAccountTransition()

        await clearTestIndexedDb()
        resetStorageScopeForTests()

        useStorageStatusStore
            .getState()
            .resetKeyForTests(WORKSPACES_STORAGE_KEY, true)
        useStorageStatusStore
            .getState()
            .resetKeyForTests(STATE_ENGINE_STORAGE_KEY, true)
        useStorageStatusStore
            .getState()
            .resetKeyForTests(SYNC_QUEUE_STORAGE_KEY, true)
        useStorageStatusStore
            .getState()
            .resetKeyForTests(NAVIGATION_STORAGE_KEY, true)
    })

    afterEach(async () => {
        resetSyncEngineForTests()
        await flushPendingStorageOperations()
        setNavigatorOnline(true)
        vi.unstubAllGlobals()
    })

    it('isolates Account A offline changes across logout -> Account B -> logout -> Account A without cross-account sync', async () => {
        const wsAId = '1111aaaa-1111-1111-1111-111111111111'
        const wsBId = '2222bbbb-2222-2222-2222-222222222222'

        const workspaceA: WorkspaceResponse = {
            id: wsAId,
            name: 'Alice Private Workspace',
            dashboardId: 'sales-analytics',
            clientSlug: 'alice-private',
            currentServerVersion: 3,
            schemaVersion: 1,
            role: 'OWNER',
            createdAt: '2026-12-01T10:00:00',
            updatedAt: '2026-12-02T10:00:00',
        }

        const workspaceB: WorkspaceResponse = {
            id: wsBId,
            name: 'Bob Workspace',
            dashboardId: 'sales-analytics',
            clientSlug: 'bob-ws',
            currentServerVersion: 1,
            schemaVersion: 1,
            role: 'OWNER',
            createdAt: '2026-12-01T10:00:00',
            updatedAt: '2026-12-02T10:00:00',
        }

        let offline = false
        const crossUserRequests: Array<{ url: string; auth?: string }> = []

        fetchMock.mockImplementation(async (input, init) => {
            const url = String(input)
            const headers = (init?.headers as Record<string, string>) ?? {}
            const authHeader = headers['Authorization']

            if (url.endsWith('/v1/auth/login')) {
                const body = JSON.parse(String(init?.body)) as { email: string }
                return jsonResponse(
                    body.email.startsWith('bob') ? authB : authA,
                    200
                )
            }
            if (url.endsWith('/v1/auth/logout')) {
                return jsonResponse({ message: 'Logged out' }, 200)
            }

            if (offline) {
                throw new TypeError('Offline')
            }

            if (
                authHeader === `Bearer ${authB.accessToken}` &&
                (url.includes(`/v1/workspaces/${wsAId}/sync`) ||
                    url.includes(`/v1/workspaces/${wsAId}/snapshots`) ||
                    url.endsWith(`/v1/workspaces/${wsAId}`))
            ) {
                crossUserRequests.push({ url, auth: authHeader })
            }

            if (url.includes(`/v1/workspaces/${wsAId}/conflicts`)) {
                return jsonResponse({
                    content: [],
                    page: 0,
                    size: 20,
                    totalElements: 0,
                    totalPages: 0,
                })
            }
            if (url.includes(`/v1/workspaces/${wsAId}/snapshots`)) {
                return jsonResponse({
                    content: [],
                    page: 0,
                    size: 20,
                    totalElements: 0,
                    totalPages: 0,
                })
            }
            if (url.endsWith(`/v1/workspaces/${wsAId}`)) {
                return jsonResponse(workspaceA, 200)
            }
            if (url.includes('/v1/workspaces')) {
                const content =
                    authHeader === `Bearer ${authB.accessToken}`
                        ? [workspaceB]
                        : [workspaceA]
                return jsonResponse({
                    content,
                    page: 0,
                    size: 12,
                    totalElements: content.length,
                    totalPages: 1,
                })
            }
            return jsonResponse({}, 404)
        })

        // 1. Account A logs in and opens Workspace A
        renderRoutedApp(['/login'])
        fireEvent.change(screen.getByLabelText(/^email$/i), {
            target: { value: userA.email },
        })
        fireEvent.change(screen.getByLabelText(/^password$/i), {
            target: { value: 'StrongPass123!' },
        })
        fireEvent.click(screen.getByRole('button', { name: /sign in/i }))

        await waitFor(() => {
            expect(
                screen.getByRole('heading', { name: 'Alice Private Workspace' })
            ).toBeInTheDocument()
        })

        fireEvent.click(
            screen.getByRole('heading', { name: 'Alice Private Workspace' })
        )

        await waitFor(() => {
            expect(screen.getByLabelText(/analyst notes/i)).toBeInTheDocument()
        })

        // 2. Account A goes offline, edits notes, and saves an offline snapshot
        offline = true
        setNavigatorOnline(false)
        fireEvent.change(screen.getByLabelText(/analyst notes/i), {
            target: { value: 'Alice confidential offline notes' },
        })

        await waitFor(
            () => {
                expect(useSyncQueueStore.getState().items).toHaveLength(1)
            },
            { timeout: 2000 }
        )

        fireEvent.click(screen.getByRole('button', { name: /back to dashboard/i }))
        await waitFor(() => {
            expect(screen.getByText('Pending Sync')).toBeInTheDocument()
        })

        // 3. Account A logs out
        fireEvent.click(screen.getByRole('button', { name: /sign out/i }))
        await waitFor(() => {
            expect(
                screen.getByRole('heading', { name: /sign in/i })
            ).toBeInTheDocument()
        })

        expect(useWorkspaceStore.getState().workspaces).toHaveLength(0)
        expect(useWorkspaceStateStore.getState().snapshots).toHaveLength(0)
        expect(Object.keys(useWorkspaceStateStore.getState().sessions)).toHaveLength(0)
        expect(useSyncQueueStore.getState().items).toHaveLength(0)

        // Ensure Account A's scoped IndexedDB records are preserved
        await flushPendingStorageOperations()
        const dbAfterLogout = await openDB('flowback-storage', 1)
        const rawAliceQueue = await dbAfterLogout.get(
            'zustand',
            getScopedStorageKey(SYNC_QUEUE_STORAGE_KEY, userA.id)
        )
        dbAfterLogout.close()
        expect(typeof rawAliceQueue).toBe('string')
        expect(rawAliceQueue).toContain('Alice confidential offline notes')

        // 4. Account B logs in while online -> must NOT see or flush Account A's data
        offline = false
        setNavigatorOnline(true)
        fireEvent.change(screen.getByLabelText(/^email$/i), {
            target: { value: userB.email },
        })
        fireEvent.change(screen.getByLabelText(/^password$/i), {
            target: { value: 'StrongPass123!' },
        })
        fireEvent.click(screen.getByRole('button', { name: /sign in/i }))

        await waitFor(() => {
            expect(
                screen.getByRole('heading', { name: 'Bob Workspace' })
            ).toBeInTheDocument()
        })

        await act(async () => {
            await flushSyncQueue()
        })

        expect(
            screen.queryByText('Alice Private Workspace')
        ).not.toBeInTheDocument()
        expect(useSyncQueueStore.getState().items).toHaveLength(0)
        expect(useWorkspaceStateStore.getState().sessions[wsAId]).toBeUndefined()
        expect(crossUserRequests).toHaveLength(0)

        const bobPendingCard = screen
            .getByText('Pending Sync')
            .closest('div')?.parentElement
        expect(bobPendingCard).toBeTruthy()
        expect(within(bobPendingCard!).getByText('00')).toBeInTheDocument()

        // 5. Account B logs out, Account A logs back in (offline) -> Account A's unsynced changes are restored
        fireEvent.click(screen.getByRole('button', { name: /sign out/i }))
        await waitFor(() => {
            expect(
                screen.getByRole('heading', { name: /sign in/i })
            ).toBeInTheDocument()
        })

        offline = true
        setNavigatorOnline(false)
        fireEvent.change(screen.getByLabelText(/^email$/i), {
            target: { value: userA.email },
        })
        fireEvent.change(screen.getByLabelText(/^password$/i), {
            target: { value: 'StrongPass123!' },
        })
        fireEvent.click(screen.getByRole('button', { name: /sign in/i }))

        await waitFor(() => {
            expect(
                screen.getByRole('heading', { name: 'Alice Private Workspace' })
            ).toBeInTheDocument()
        })

        expect(useSyncQueueStore.getState().items).toHaveLength(1)
        expect(useSyncQueueStore.getState().items[0]).toMatchObject({
            type: 'SYNC_STATE',
            workspaceId: wsAId,
            payload: { notes: 'Alice confidential offline notes' },
        })
        expect(
            useWorkspaceStateStore.getState().sessions[wsAId]?.notes
        ).toBe('Alice confidential offline notes')

        const alicePendingCard = screen
            .getByText('Pending Sync')
            .closest('div')?.parentElement
        expect(alicePendingCard).toBeTruthy()
        expect(within(alicePendingCard!).getByText('01')).toBeInTheDocument()

        await waitFor(() => {
            expect(useWorkspaceStore.getState().isLoadingRemote).toBe(false)
        })
    })

    it('adopts legacy records with conclusive ownership safely without deleting originals', async () => {
        const legacyWsId = '3333cccc-3333-3333-3333-333333333333'
        const legacyWorkspaces = JSON.stringify({
            state: {
                workspaces: [
                    {
                        id: legacyWsId,
                        name: 'Legacy Owned Workspace',
                        description: 'Owned by Alice',
                        currentServerVersion: 5,
                        schemaVersion: 1,
                        role: 'OWNER',
                        updatedAt: '2026-12-01T12:00:00.000Z',
                        isDemo: false,
                        syncStatus: 'synced',
                    },
                ],
            },
            version: 0,
        })
        const legacyState = JSON.stringify({
            state: {
                sessions: {
                    [legacyWsId]: {
                        period: '6',
                        notes: 'Alice legacy unsynced note',
                        scrollY: 120,
                        lastSaved: '2026-12-01T12:05:00.000Z',
                        baseServerVersion: 5,
                        localRevision: 9,
                        dirty: true,
                    },
                },
                snapshots: [
                    {
                        id: 'snap-legacy-owned',
                        workspaceId: legacyWsId,
                        period: '6',
                        notes: 'v5 server snapshot',
                        scrollY: 0,
                        createdAt: '2026-12-01T11:00:00.000Z',
                        serverVersion: 5,
                        createdByUserId: userA.id,
                        syncStatus: 'synced',
                    },
                ],
                recoveryCount: 1,
            },
            version: 0,
        })
        const legacyQueue = JSON.stringify({
            state: {
                items: [
                    {
                        id: `state-${legacyWsId}`,
                        type: 'SYNC_STATE',
                        workspaceId: legacyWsId,
                        idempotencyKey: 'legacy-idem-1',
                        baseServerVersion: 5,
                        localRevision: 9,
                        schemaVersion: 1,
                        payload: {
                            period: '6',
                            notes: 'Alice legacy unsynced note',
                            scrollY: 120,
                        },
                        status: 'pending',
                        attempts: 0,
                        lastError: null,
                        createdAt: '2026-12-01T12:05:00.000Z',
                        updatedAt: '2026-12-01T12:05:00.000Z',
                    },
                ],
                conflictsByWorkspace: {},
                lastAutoSyncAt: null,
            },
            version: 0,
        })

        const db = await openDB('flowback-storage', 1)
        await db.put('zustand', legacyWorkspaces, WORKSPACES_STORAGE_KEY)
        await db.put('zustand', legacyState, STATE_ENGINE_STORAGE_KEY)
        await db.put('zustand', legacyQueue, SYNC_QUEUE_STORAGE_KEY)
        db.close()

        fetchMock.mockImplementation(async (input) => {
            const url = String(input)
            if (url.endsWith('/v1/auth/login')) {
                return jsonResponse(authA, 200)
            }
            return jsonResponse({}, 404)
        })

        setNavigatorOnline(false)
        await useAuthStore.getState().login(userA.email, 'StrongPass123!')

        expect(useWorkspaceStore.getState().workspaces[0]?.name).toBe(
            'Legacy Owned Workspace'
        )
        expect(
            useWorkspaceStateStore.getState().sessions[legacyWsId]?.notes
        ).toBe('Alice legacy unsynced note')
        expect(useSyncQueueStore.getState().items).toHaveLength(1)

        // Original legacy records must remain preserved unchanged
        const verifyDb = await openDB('flowback-storage', 1)
        expect(await verifyDb.get('zustand', WORKSPACES_STORAGE_KEY)).toBe(
            legacyWorkspaces
        )
        expect(await verifyDb.get('zustand', STATE_ENGINE_STORAGE_KEY)).toBe(
            legacyState
        )
        expect(await verifyDb.get('zustand', SYNC_QUEUE_STORAGE_KEY)).toBe(
            legacyQueue
        )
        expect(
            await verifyDb.get(
                'zustand',
                getScopedStorageKey(SYNC_QUEUE_STORAGE_KEY, userA.id)
            )
        ).toBe(legacyQueue)
        verifyDb.close()
    })

    it('quarantines and preserves legacy records when ownership cannot be established conclusively', async () => {
        const legacyWsId = '4444dddd-4444-4444-4444-444444444444'
        const legacyWorkspaces = JSON.stringify({
            state: {
                workspaces: [
                    {
                        id: legacyWsId,
                        name: 'Unclaimed Legacy Workspace',
                        description: 'Unknown owner',
                        currentServerVersion: 2,
                        schemaVersion: 1,
                        updatedAt: '2026-12-01T12:00:00.000Z',
                        isDemo: false,
                        syncStatus: 'synced',
                    },
                ],
            },
            version: 0,
        })
        const legacyStateNoOwner = JSON.stringify({
            state: {
                sessions: {
                    [legacyWsId]: {
                        period: '6',
                        notes: 'Unattributed legacy notes',
                        scrollY: 0,
                        lastSaved: '2026-12-01T12:05:00.000Z',
                        baseServerVersion: 2,
                        localRevision: 3,
                        dirty: true,
                    },
                },
                snapshots: [
                    {
                        id: 'snap-no-owner',
                        workspaceId: legacyWsId,
                        period: '6',
                        notes: 'Snapshot missing createdByUserId',
                        scrollY: 0,
                        createdAt: '2026-12-01T11:00:00.000Z',
                    },
                ],
                recoveryCount: 0,
            },
            version: 0,
        })
        const legacyQueue = JSON.stringify({
            state: {
                items: [
                    {
                        id: `state-${legacyWsId}`,
                        type: 'SYNC_STATE',
                        workspaceId: legacyWsId,
                        idempotencyKey: 'unknown-owner-key',
                        baseServerVersion: 2,
                        localRevision: 3,
                        schemaVersion: 1,
                        payload: {
                            period: '6',
                            notes: 'Unattributed legacy notes',
                            scrollY: 0,
                        },
                        status: 'pending',
                        attempts: 0,
                        lastError: null,
                        createdAt: '2026-12-01T12:05:00.000Z',
                        updatedAt: '2026-12-01T12:05:00.000Z',
                    },
                ],
                conflictsByWorkspace: {},
                lastAutoSyncAt: null,
            },
            version: 0,
        })

        const db = await openDB('flowback-storage', 1)
        await db.put('zustand', legacyWorkspaces, WORKSPACES_STORAGE_KEY)
        await db.put('zustand', legacyStateNoOwner, STATE_ENGINE_STORAGE_KEY)
        await db.put('zustand', legacyQueue, SYNC_QUEUE_STORAGE_KEY)
        db.close()

        fetchMock.mockImplementation(async (input) => {
            const url = String(input)
            if (url.endsWith('/v1/auth/login')) {
                return jsonResponse(authA, 200)
            }
            return jsonResponse({}, 404)
        })

        setNavigatorOnline(false)
        await useAuthStore.getState().login(userA.email, 'StrongPass123!')

        // Quarantined: authenticated user must NOT adopt unattributed legacy data
        expect(useWorkspaceStore.getState().workspaces).toHaveLength(0)
        expect(useWorkspaceStateStore.getState().snapshots).toHaveLength(0)
        expect(
            useWorkspaceStateStore.getState().sessions[legacyWsId]
        ).toBeUndefined()
        expect(useSyncQueueStore.getState().items).toHaveLength(0)

        // Original legacy records remain completely intact in IndexedDB
        const verifyDb = await openDB('flowback-storage', 1)
        expect(await verifyDb.get('zustand', WORKSPACES_STORAGE_KEY)).toBe(
            legacyWorkspaces
        )
        expect(await verifyDb.get('zustand', STATE_ENGINE_STORAGE_KEY)).toBe(
            legacyStateNoOwner
        )
        expect(await verifyDb.get('zustand', SYNC_QUEUE_STORAGE_KEY)).toBe(
            legacyQueue
        )
        verifyDb.close()
    })

    it('drops in-flight requests from Account A if logout/login switches to Account B before resolution', async () => {
        useAuthStore.getState().setSessionFromAuthResponse(authA)

        let resolveSlowWorkspaces!: (res: Response) => void
        const slowWorkspacesPromise = new Promise<Response>((resolve) => {
            resolveSlowWorkspaces = resolve
        })

        let resolveSlowSync!: (res: Response) => void
        const slowSyncPromise = new Promise<Response>((resolve) => {
            resolveSlowSync = resolve
        })

        const wsAId = '5555eeee-5555-5555-5555-555555555555'
        useWorkspaceStateStore.getState().updateSession(wsAId, {
            notes: 'Alice in-flight note',
        })

        fetchMock.mockImplementation((input) => {
            const url = String(input)
            if (url.includes('/v1/workspaces') && url.endsWith('/sync')) {
                return slowSyncPromise
            }
            if (url.includes('/v1/workspaces')) {
                return slowWorkspacesPromise
            }
            if (url.endsWith('/v1/auth/login')) {
                return Promise.resolve(jsonResponse(authB, 200))
            }
            if (url.endsWith('/v1/auth/logout')) {
                return Promise.resolve(jsonResponse({ message: 'ok' }, 200))
            }
            return Promise.resolve(jsonResponse({}, 404))
        })

        const pendingFetch = useWorkspaceStore.getState().fetchWorkspaces(0, 12)
        const pendingFlush = flushSyncQueue()

        // Switch user before Account A requests resolve
        await useAuthStore.getState().logout()
        await useAuthStore.getState().login(userB.email, 'StrongPass123!')

        resolveSlowWorkspaces(
            jsonResponse({
                content: [
                    {
                        id: wsAId,
                        name: 'Stale Alice Workspace',
                        dashboardId: 'sales-analytics',
                        currentServerVersion: 1,
                        schemaVersion: 1,
                        role: 'OWNER',
                        createdAt: '2026-12-01T10:00:00',
                        updatedAt: '2026-12-02T10:00:00',
                    },
                ],
                page: 0,
                size: 12,
                totalElements: 1,
                totalPages: 1,
            })
        )
        resolveSlowSync(
            jsonResponse({
                syncOperationId: 'sync-op-stale',
                workspaceId: wsAId,
                idempotencyKey: 'stale',
                outcome: 'SUCCESS',
                responseStatus: 200,
                baseServerVersion: 0,
                localRevision: 1,
                resultingServerVersion: 1,
                schemaVersion: 1,
                snapshotId: 'snap-stale',
                snapshot: {
                    id: 'snap-stale',
                    workspaceId: wsAId,
                    serverVersion: 1,
                    schemaVersion: 1,
                    snapshotJson: { period: '6', notes: 'Stale', scrollY: 0 },
                    reason: 'sync',
                    createdByUserId: userA.id,
                    deviceSessionId: authA.sessionId,
                    createdAt: '2026-12-02T10:00:00',
                },
                conflict: null,
                createdAt: '2026-12-02T10:00:00',
            })
        )

        await Promise.all([pendingFetch, pendingFlush])

        expect(useAuthStore.getState().user?.id).toBe(userB.id)
        expect(useWorkspaceStore.getState().workspaces).toHaveLength(0)
        expect(useWorkspaceStateStore.getState().snapshots).toHaveLength(0)
        expect(useSyncQueueStore.getState().items).toHaveLength(0)
    })

    it('preserves offline authentication and Account A scoped IndexedDB state on bootstrapAuth network failure', async () => {
        const wsId = '6666ffff-6666-6666-6666-666666666666'
        window.localStorage.setItem(
            AUTH_STORAGE_KEY,
            JSON.stringify({
                accessToken: authA.accessToken,
                refreshToken: authA.refreshToken,
                sessionId: authA.sessionId,
                user: userA,
            })
        )

        useAuthStore.setState({
            accessToken: authA.accessToken,
            refreshToken: authA.refreshToken,
            sessionId: authA.sessionId,
            user: userA,
            isAuthenticated: true,
            isBootstrapping: true,
            hasBootstrapped: false,
        })

        const db = await openDB('flowback-storage', 1)
        await db.put(
            'zustand',
            JSON.stringify({
                state: {
                    sessions: {
                        [wsId]: {
                            period: '6',
                            notes: 'Offline cached note for Alice',
                            scrollY: 0,
                            lastSaved: '2026-12-02T10:00:00',
                            baseServerVersion: 2,
                            localRevision: 4,
                            dirty: true,
                        },
                    },
                    snapshots: [],
                    recoveryCount: 0,
                },
                version: 0,
            }),
            getScopedStorageKey(STATE_ENGINE_STORAGE_KEY, userA.id)
        )
        db.close()

        fetchMock.mockRejectedValue(new TypeError('Offline'))
        setNavigatorOnline(false)

        resetStorageScopeForTests()
        await useWorkspaceStateStore.persist.rehydrate()
        await useAuthStore.getState().bootstrapAuth()

        expect(useAuthStore.getState().isAuthenticated).toBe(true)
        expect(useAuthStore.getState().user?.id).toBe(userA.id)
        expect(
            useWorkspaceStateStore.getState().sessions[wsId]?.notes
        ).toBe('Offline cached note for Alice')
    })

    it('isolates snapshots, conflicts, and IndexedDB partitions between Account A and Account B and blocks unauthorized workspace route access', async () => {
        const wsAId = '7777aaaa-7777-7777-7777-777777777777'
        const wsBId = '8888bbbb-8888-8888-8888-888888888888'

        const workspaceA: WorkspaceResponse = {
            id: wsAId,
            name: 'Alice Confidential Board',
            dashboardId: 'sales-analytics',
            clientSlug: 'alice-board',
            currentServerVersion: 4,
            schemaVersion: 1,
            role: 'OWNER',
            createdAt: '2026-12-01T10:00:00',
            updatedAt: '2026-12-02T10:00:00',
        }
        const workspaceB: WorkspaceResponse = {
            id: wsBId,
            name: 'Bob Isolated Board',
            dashboardId: 'sales-analytics',
            clientSlug: 'bob-board',
            currentServerVersion: 2,
            schemaVersion: 1,
            role: 'OWNER',
            createdAt: '2026-12-01T10:00:00',
            updatedAt: '2026-12-02T10:00:00',
        }

        const bobSentUrls: string[] = []
        let offline = false

        fetchMock.mockImplementation(async (input, init) => {
            const url = String(input)
            const authHeader = (init?.headers as Record<string, string>)?.[
                'Authorization'
            ]

            if (url.endsWith('/v1/auth/login')) {
                const body = JSON.parse(String(init?.body)) as { email: string }
                return jsonResponse(
                    body.email.startsWith('bob') ? authB : authA,
                    200
                )
            }
            if (url.endsWith('/v1/auth/logout')) {
                return jsonResponse({ message: 'Logged out' }, 200)
            }

            if (authHeader === `Bearer ${authB.accessToken}`) {
                bobSentUrls.push(url)
                if (url.includes(`/v1/workspaces/${wsAId}`)) {
                    return jsonResponse(
                        {
                            status: 403,
                            error: 'Forbidden',
                            message: 'You do not have access to this workspace',
                            path: url,
                        },
                        403
                    )
                }
            }

            if (offline) {
                throw new TypeError('Offline')
            }

            if (url.includes(`/v1/workspaces/${wsAId}/conflicts`)) {
                return jsonResponse({
                    content: [],
                    page: 0,
                    size: 20,
                    totalElements: 0,
                    totalPages: 0,
                })
            }
            if (url.includes(`/v1/workspaces/${wsBId}/conflicts`)) {
                return jsonResponse({
                    content: [],
                    page: 0,
                    size: 20,
                    totalElements: 0,
                    totalPages: 0,
                })
            }
            if (url.includes(`/v1/workspaces/${wsAId}/snapshots`)) {
                return jsonResponse({
                    content: [],
                    page: 0,
                    size: 20,
                    totalElements: 0,
                    totalPages: 0,
                })
            }
            if (url.includes(`/v1/workspaces/${wsBId}/snapshots`)) {
                return jsonResponse({
                    content: [],
                    page: 0,
                    size: 20,
                    totalElements: 0,
                    totalPages: 0,
                })
            }
            if (url.includes(`/v1/workspaces/${wsBId}/recovery-events`)) {
                return jsonResponse({
                    content: [],
                    page: 0,
                    size: 10,
                    totalElements: 0,
                    totalPages: 0,
                })
            }
            if (url.endsWith(`/v1/workspaces/${wsAId}`)) {
                return jsonResponse(workspaceA, 200)
            }
            if (url.endsWith(`/v1/workspaces/${wsBId}`)) {
                return jsonResponse(workspaceB, 200)
            }
            if (url.includes('/v1/workspaces')) {
                const content =
                    authHeader === `Bearer ${authB.accessToken}`
                        ? [workspaceB]
                        : [workspaceA]
                return jsonResponse({
                    content,
                    page: 0,
                    size: 12,
                    totalElements: content.length,
                    totalPages: 1,
                })
            }
            return jsonResponse({}, 404)
        })

        // 1. Account A logs in, opens Workspace A, goes offline, creates offline snapshot + pending conflict
        await useAuthStore.getState().login(userA.email, 'StrongPass123!')
        await useWorkspaceStore.getState().fetchWorkspaces(0, 12)
        useWorkspaceStateStore.getState().updateSession(wsAId, {
            notes: 'Alice snapshot secret note',
            period: '12',
        })
        offline = true
        setNavigatorOnline(false)
        const snapRes = await useWorkspaceStateStore
            .getState()
            .createSnapshotRemote(wsAId, 'manual')
        expect(snapRes.ok).toBe(true)
        expect(snapRes.synced).toBe(false)
        useSyncQueueStore.getState().setConflicts(wsAId, [
            {
                id: '9999aaaa-9999-9999-9999-999999999999',
                workspaceId: wsAId,
                syncOperationId: '8888aaaa-8888-8888-8888-888888888888',
                baseServerVersion: 3,
                serverVersion: 4,
                serverSnapshotId: null,
                serverSnapshotJson: { period: '6', notes: 'Server', scrollY: 0 },
                clientSnapshotJson: {
                    period: '12',
                    notes: 'Alice snapshot secret note',
                    scrollY: 0,
                },
                status: 'OPEN',
                resolutionStrategy: null,
                resolvedSnapshotId: null,
                resolvedByUserId: null,
                createdAt: '2026-12-02T10:05:00',
                resolvedAt: null,
            },
        ])
        useWorkspaceStateStore
            .getState()
            .setMergeDraft('9999aaaa-9999-9999-9999-999999999999', {
                workspaceId: wsAId,
                notes: 'Alice secret merge draft',
                workflowStage: 'review',
            })
        await flushPendingStorageOperations()

        // 2. Account A logs out -> Account B logs in online
        await useAuthStore.getState().logout()
        offline = false
        setNavigatorOnline(true)
        await useAuthStore.getState().login(userB.email, 'StrongPass123!')
        await useWorkspaceStore.getState().fetchWorkspaces(0, 12)

        expect(
            useWorkspaceStore.getState().workspaces.map((w) => w.id)
        ).toEqual([wsBId])
        expect(useWorkspaceStateStore.getState().snapshots).toHaveLength(0)
        expect(useWorkspaceStateStore.getState().mergeDrafts).toEqual({})
        expect(
            useSyncQueueStore.getState().conflictsByWorkspace[wsAId]
        ).toBeUndefined()
        expect(useSyncQueueStore.getState().items).toHaveLength(0)

        // Account B creates its own offline snapshot in Workspace B
        offline = true
        setNavigatorOnline(false)
        useWorkspaceStateStore.getState().updateSession(wsBId, {
            notes: 'Bob private draft',
        })
        await useWorkspaceStateStore
            .getState()
            .createSnapshotRemote(wsBId, 'manual')
        await flushPendingStorageOperations()

        // Verify per-user IndexedDB partitions are isolated on disk
        const db = await openDB('flowback-storage', 1)
        const rawAliceState = (await db.get(
            'zustand',
            getScopedStorageKey(STATE_ENGINE_STORAGE_KEY, userA.id)
        )) as string
        const rawBobState = (await db.get(
            'zustand',
            getScopedStorageKey(STATE_ENGINE_STORAGE_KEY, userB.id)
        )) as string
        const rawAliceQueue = (await db.get(
            'zustand',
            getScopedStorageKey(SYNC_QUEUE_STORAGE_KEY, userA.id)
        )) as string
        const rawBobQueue = (await db.get(
            'zustand',
            getScopedStorageKey(SYNC_QUEUE_STORAGE_KEY, userB.id)
        )) as string
        db.close()

        expect(rawAliceState).toContain('Alice snapshot secret note')
        expect(rawAliceState).not.toContain('Bob private draft')
        expect(rawBobState).toContain('Bob private draft')
        expect(rawBobState).not.toContain('Alice snapshot secret note')
        expect(rawAliceQueue).toContain(wsAId)
        expect(rawAliceQueue).not.toContain(wsBId)
        expect(rawBobQueue).toContain(wsBId)
        expect(rawBobQueue).not.toContain(wsAId)

        // 3. Account B navigates directly to Account A's workspace route while online -> blocked with 403
        offline = false
        setNavigatorOnline(true)
        const unauthorizedMount = renderRoutedApp([`/workspace/${wsAId}`])

        await waitFor(() => {
            expect(screen.getByText('Workspace not found')).toBeInTheDocument()
        })
        expect(
            screen.getByText('You do not have access to this workspace')
        ).toBeInTheDocument()
        expect(
            screen.queryByText('Alice snapshot secret note')
        ).not.toBeInTheDocument()
        expect(
            bobSentUrls.some(
                (u) => u.endsWith(`/v1/workspaces/${wsAId}`)
            )
        ).toBe(true)
        // Account B must not have sent Alice's snapshots or sync ops
        expect(
            bobSentUrls.some((u) => u.includes(`/v1/workspaces/${wsAId}/sync`))
        ).toBe(false)
        expect(
            bobSentUrls.some((u) =>
                u.includes(`/v1/workspaces/${wsAId}/snapshots`)
            )
        ).toBe(false)

        unauthorizedMount.unmount()

        // 4. Switch back to Account A offline -> Alice's snapshot & conflict are intact and Bob's data is absent
        await useAuthStore.getState().logout()
        offline = true
        setNavigatorOnline(false)
        await useAuthStore.getState().login(userA.email, 'StrongPass123!')

        expect(
            useWorkspaceStore.getState().workspaces.map((w) => w.id)
        ).toEqual([wsAId])
        expect(
            useWorkspaceStateStore
                .getState()
                .snapshots.filter((s) => s.workspaceId === wsAId)
        ).toHaveLength(1)
        expect(
            useWorkspaceStateStore.getState().snapshots.some(
                (s) => s.workspaceId === wsBId
            )
        ).toBe(false)
        expect(
            useSyncQueueStore.getState().conflictsByWorkspace[wsAId]
        ).toHaveLength(1)
        expect(
            useWorkspaceStateStore.getState().mergeDrafts[
                '9999aaaa-9999-9999-9999-999999999999'
            ]
        ).toMatchObject({
            workspaceId: wsAId,
            notes: 'Alice secret merge draft',
            workflowStage: 'review',
        })
    })

    it('P1 Batch 1: isolates navigation state, dashboard filters, scroll, sidebar section, and modal drafts across guest -> user A -> user B -> user A transitions', async () => {
        const wsAId = 'aaaa7777-1111-1111-1111-111111111111'
        const wsBId = 'bbbb7777-2222-2222-2222-222222222222'

        const wsA: WorkspaceResponse = {
            id: wsAId,
            name: 'Alice Executive Plan',
            dashboardId: 'sales-analytics',
            clientSlug: 'alice-exec',
            currentServerVersion: 2,
            schemaVersion: 2,
            role: 'OWNER',
            createdAt: '2026-12-01T10:00:00',
            updatedAt: '2026-12-06T10:00:00',
        }
        const wsB: WorkspaceResponse = {
            id: wsBId,
            name: 'Bob Revenue Model',
            dashboardId: 'sales-analytics',
            clientSlug: 'bob-rev',
            currentServerVersion: 1,
            schemaVersion: 1,
            role: 'OWNER',
            createdAt: '2026-12-01T10:00:00',
            updatedAt: '2026-12-06T10:00:00',
        }

        fetchMock.mockImplementation(async (input, init) => {
            const url = String(input)
            const headers = (init?.headers as Record<string, string>) ?? {}
            const authHeader = headers['Authorization']

            if (url.endsWith('/v1/auth/login')) {
                const body = JSON.parse(String(init?.body)) as { email: string }
                return jsonResponse(
                    body.email.startsWith('bob') ? authB : authA,
                    200
                )
            }
            if (url.endsWith('/v1/auth/logout')) {
                return jsonResponse({ message: 'Logged out' }, 200)
            }
            if (url.includes('/v1/workspaces?')) {
                const content =
                    authHeader === `Bearer ${authB.accessToken}` ? [wsB] : [wsA]
                return jsonResponse({
                    content,
                    page: 0,
                    size: 12,
                    totalElements: 1,
                    totalPages: 1,
                })
            }
            return jsonResponse({}, 404)
        })

        // 1. Guest scope records navigation & modal draft
        useNavigationStore.getState().recordRouteVisit('/workspace/1')
        useNavigationStore.getState().setDashboardSearchQuery('GuestFilter')
        useNavigationStore.getState().setDashboardScrollY(180)
        useNavigationStore.getState().setActiveSidebarSection('Recovery Center')
        useNavigationStore.getState().setCreateWorkspaceDraft({
            name: 'Guest Unfinished WS',
            description: 'Guest draft desc',
            clientSlug: '',
        })
        await flushPendingStorageOperations()

        // 2. Guest logs in as Account A -> guest navigation & drafts must not leak
        await useAuthStore.getState().login(userA.email, 'StrongPass123!')
        expect(useNavigationStore.getState().lastVisitedRoute).toBeNull()
        expect(useNavigationStore.getState().dashboardSearchQuery).toBe('')
        expect(useNavigationStore.getState().dashboardScrollY).toBe(0)
        expect(useNavigationStore.getState().activeSidebarSection).toBe(
            'Overview'
        )
        expect(useNavigationStore.getState().createWorkspaceDraft).toBeNull()

        // Account A saves its own navigation & modal drafts
        await useWorkspaceStore.getState().fetchWorkspaces(0, 12)
        useNavigationStore.getState().recordRouteVisit(`/workspace/${wsAId}`)
        useNavigationStore.getState().setDashboardSearchQuery('Alice Exec')
        useNavigationStore.getState().setDashboardPage(1)
        useNavigationStore.getState().setDashboardScrollY(340)
        useNavigationStore.getState().setActiveSidebarSection('Device Activity')
        useNavigationStore.getState().setCreateWorkspaceDraft({
            name: 'Alice Secret Create Draft',
            description: 'Confidential Q4',
            clientSlug: 'alice-q4',
        })
        useNavigationStore.getState().setEditWorkspaceDraft(wsAId, {
            name: 'Alice Edited Title',
            clientSlug: 'alice-edited',
            description: 'Alice edited desc',
        })
        await flushPendingStorageOperations()

        // 3. Account A logs out -> Account B logs in -> Account A's navigation & drafts are isolated
        await useAuthStore.getState().logout()
        expect(useNavigationStore.getState().lastVisitedRoute).toBeNull()
        expect(useNavigationStore.getState().createWorkspaceDraft).toBeNull()

        await useAuthStore.getState().login(userB.email, 'StrongPass123!')
        await useWorkspaceStore.getState().fetchWorkspaces(0, 12)

        expect(useNavigationStore.getState().lastVisitedRoute).toBeNull()
        expect(useNavigationStore.getState().dashboardSearchQuery).toBe('')
        expect(useNavigationStore.getState().dashboardPage).toBe(0)
        expect(useNavigationStore.getState().activeSidebarSection).toBe(
            'Overview'
        )
        expect(useNavigationStore.getState().createWorkspaceDraft).toBeNull()
        expect(
            useNavigationStore.getState().editWorkspaceDrafts[wsAId]
        ).toBeUndefined()

        // Account B saves its own state and renders Dashboard (must NOT see Alice's Resume banner or draft)
        useNavigationStore.getState().recordRouteVisit(`/workspace/${wsBId}`)
        useNavigationStore.getState().setDashboardSearchQuery('Bob Rev')
        useNavigationStore.getState().setCreateWorkspaceDraft({
            name: 'Bob Draft WS',
            description: 'Bob draft',
            clientSlug: 'bob-draft',
        })
        await flushPendingStorageOperations()

        const bobDash = renderRoutedApp(['/'])
        await waitFor(() => {
            expect(screen.getByText('Dashboard Overview')).toBeInTheDocument()
        })
        expect(
            screen.getByRole('region', { name: /resume where you left off/i })
        ).toHaveTextContent('Bob Revenue Model')
        expect(screen.queryByText('Alice Executive Plan')).not.toBeInTheDocument()
        expect(screen.getByLabelText(/^search workspaces$/i)).toHaveValue('Bob Rev')
        bobDash.unmount()

        // Verify distinct IndexedDB keys on disk
        const db = await openDB('flowback-storage', 1)
        const rawGuestNav = (await db.get(
            'zustand',
            `${NAVIGATION_STORAGE_KEY}:guest`
        )) as string
        const rawAliceNav = (await db.get(
            'zustand',
            getScopedStorageKey(NAVIGATION_STORAGE_KEY, userA.id)
        )) as string
        const rawBobNav = (await db.get(
            'zustand',
            getScopedStorageKey(NAVIGATION_STORAGE_KEY, userB.id)
        )) as string
        db.close()

        expect(rawGuestNav).toContain('Guest Unfinished WS')
        expect(rawGuestNav).not.toContain('Alice Secret Create Draft')
        expect(rawAliceNav).toContain('Alice Secret Create Draft')
        expect(rawAliceNav).toContain('Alice Edited Title')
        expect(rawAliceNav).not.toContain('Bob Draft WS')
        expect(rawBobNav).toContain('Bob Draft WS')
        expect(rawBobNav).not.toContain('Alice Secret Create Draft')

        // 4. Switch back to Account A -> Alice's navigation & drafts restore intact
        await useAuthStore.getState().logout()
        await useAuthStore.getState().login(userA.email, 'StrongPass123!')

        expect(useNavigationStore.getState()).toMatchObject({
            lastVisitedRoute: `/workspace/${wsAId}`,
            lastWorkspaceId: wsAId,
            dashboardSearchQuery: 'Alice Exec',
            dashboardPage: 1,
            dashboardScrollY: 340,
            activeSidebarSection: 'Device Activity',
            createWorkspaceDraft: {
                name: 'Alice Secret Create Draft',
            },
        })
        expect(
            useNavigationStore.getState().editWorkspaceDrafts[wsAId]
        ).toMatchObject({
            name: 'Alice Edited Title',
        })
    })
})

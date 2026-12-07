import { StrictMode } from 'react'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import {
    render,
    screen,
    fireEvent,
    waitFor,
    act,
    within,
} from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import App from '../App'
import Dashboard from '../pages/Dashboard'
import WorkspacePage from '../pages/WorkspacePage'
import { ProtectedRoute } from '../components/auth/ProtectedRoute'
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
import {
    flushPendingStorageOperations,
    indexedDbStorage,
    runWithPersistenceSuppressed,
} from '../store/indexedDbStorage'
import { useStorageStatusStore } from '../store/storageStatusStore'
import { resetApiClientForTests } from '../api/client'
import {
    flushSyncQueue,
    resetSyncEngineForTests,
    resolveWorkspaceConflict,
    startAutoSyncListeners,
} from '../services/syncEngine'
import type {
    AuthResponse,
    ConflictResponse,
    SyncResponse,
    UserResponse,
    WorkspaceResponse,
    WorkspaceSnapshotPayload,
    WorkspaceSnapshotResponse,
} from '../api/types'

const mockUser: UserResponse = {
    id: '11111111-1111-1111-1111-111111111111',
    email: 'alex@flowback.dev',
    displayName: 'Alex Morgan',
    active: true,
    createdAt: '2026-12-01T10:00:00',
    updatedAt: '2026-12-01T10:00:00',
}

const mockAuthResponse: AuthResponse = {
    accessToken: 'jwt-access-token',
    refreshToken: 'opaque-refresh-token',
    tokenType: 'Bearer',
    expiresIn: 900,
    sessionId: '22222222-2222-2222-2222-222222222222',
    user: mockUser,
}

function jsonResponse(body: unknown, status = 200): Response {
    return new Response(JSON.stringify(body), {
        status,
        headers: { 'Content-Type': 'application/json' },
    })
}

function renderAppAt(initialEntries: string[]) {
    return render(
        <MemoryRouter initialEntries={initialEntries}>
            <Routes>
                <Route element={<ProtectedRoute />}>
                    <Route path="/" element={<Dashboard />} />
                    <Route path="/workspace/:id" element={<WorkspacePage />} />
                </Route>
            </Routes>
        </MemoryRouter>
    )
}

function setNavigatorOnline(online: boolean) {
    Object.defineProperty(window.navigator, 'onLine', {
        configurable: true,
        value: online,
    })
}

describe('Offline sync queue, auto-reconnection, pending counts, and conflict handling', () => {
    const fetchMock = vi.fn<typeof fetch>()

    beforeEach(async () => {
        resetApiClientForTests()
        resetSyncEngineForTests()
        await flushPendingStorageOperations()
        setNavigatorOnline(true)
        window.localStorage.removeItem(AUTH_STORAGE_KEY)
        fetchMock.mockReset()
        vi.stubGlobal('fetch', fetchMock)

        useAuthStore.getState().setSessionFromAuthResponse(mockAuthResponse)
        useWorkspaceStore.setState({
            workspaces: [],
            isLoadingRemote: false,
            remoteError: null,
            pagination: null,
            lastSyncedAt: null,
        })
        useWorkspaceStateStore.setState({
            sessions: {},
            snapshots: [],
            recoveryCount: 0,
            isLoadingSnapshots: false,
            snapshotSyncError: null,
        })
        useSyncQueueStore.getState().resetForTests()
        useNavigationStore.getState().resetForAccountTransition()
        await flushPendingStorageOperations()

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

    it('queues offline edits in IndexedDB, reports Pending Sync > 0 on Dashboard, and auto-syncs with version update on reconnect', async () => {
        const wsId = '77777777-7777-7777-7777-777777777777'
        let serverWorkspace: WorkspaceResponse = {
            id: wsId,
            name: 'Revenue Forecast',
            dashboardId: 'sales-analytics',
            clientSlug: 'revenue-forecast',
            currentServerVersion: 4,
            schemaVersion: 1,
            role: 'OWNER',
            createdAt: '2026-12-01T10:00:00',
            updatedAt: '2026-12-02T10:00:00',
        }

        fetchMock.mockImplementation(async (input, init) => {
            const url = String(input)
            if (url.endsWith(`/v1/workspaces/${wsId}/sync`)) {
                const body = JSON.parse(String(init?.body)) as {
                    idempotencyKey: string
                    baseServerVersion: number
                    localRevision: number
                    schemaVersion: number
                    snapshotJson: { notes?: string; period?: string; scrollY?: number }
                }
                const nextVersion = 5
                serverWorkspace = {
                    ...serverWorkspace,
                    currentServerVersion: nextVersion,
                    updatedAt: '2026-12-02T11:00:00',
                }
                const snapshotRes: WorkspaceSnapshotResponse = {
                    id: '88888888-8888-8888-8888-888888888888',
                    workspaceId: wsId,
                    serverVersion: nextVersion,
                    schemaVersion: body.schemaVersion,
                    snapshotJson: body.snapshotJson,
                    reason: 'sync',
                    createdByUserId: mockUser.id,
                    deviceSessionId: mockAuthResponse.sessionId,
                    createdAt: '2026-12-02T11:00:00',
                }
                const syncRes: SyncResponse = {
                    syncOperationId: '99999999-9999-9999-9999-999999999999',
                    workspaceId: wsId,
                    idempotencyKey: body.idempotencyKey,
                    outcome: 'SUCCESS',
                    responseStatus: 200,
                    baseServerVersion: body.baseServerVersion,
                    localRevision: body.localRevision,
                    resultingServerVersion: nextVersion,
                    schemaVersion: body.schemaVersion,
                    snapshotId: snapshotRes.id,
                    snapshot: snapshotRes,
                    conflict: null,
                    createdAt: '2026-12-02T11:00:00',
                }
                return jsonResponse(syncRes, 200)
            }
            if (url.includes(`/v1/workspaces/${wsId}/conflicts`)) {
                return jsonResponse({
                    content: [],
                    page: 0,
                    size: 20,
                    totalElements: 0,
                    totalPages: 0,
                })
            }
            if (url.includes(`/v1/workspaces/${wsId}/snapshots`)) {
                return jsonResponse({
                    content: [],
                    page: 0,
                    size: 20,
                    totalElements: 0,
                    totalPages: 0,
                })
            }
            if (url.endsWith(`/v1/workspaces/${wsId}`)) {
                return jsonResponse(serverWorkspace)
            }
            if (url.includes('/v1/workspaces')) {
                return jsonResponse({
                    content: [serverWorkspace],
                    page: 0,
                    size: 12,
                    totalElements: 1,
                    totalPages: 1,
                })
            }
            return jsonResponse({}, 404)
        })

        const stopListeners = startAutoSyncListeners()

        // Pre-populate hydrated workspace at server v4 and go offline
        useWorkspaceStore.setState({
            workspaces: [
                {
                    id: wsId,
                    name: 'Revenue Forecast',
                    description: 'sales-analytics · revenue-forecast',
                    dashboardId: 'sales-analytics',
                    clientSlug: 'revenue-forecast',
                    currentServerVersion: 4,
                    schemaVersion: 1,
                    role: 'OWNER',
                    updatedAt: '2026-12-02T10:00:00',
                    isDemo: false,
                    syncStatus: 'synced',
                },
            ],
        })

        setNavigatorOnline(false)
        act(() => {
            window.dispatchEvent(new Event('offline'))
        })

        renderAppAt([`/workspace/${wsId}`])

        await waitFor(() => {
            expect(screen.getByText('Revenue Forecast')).toBeInTheDocument()
        })

        // Edit notes while offline and navigate back to Dashboard immediately (flushes pending edit)
        fireEvent.change(screen.getByLabelText(/analyst notes/i), {
            target: { value: 'Edited while offline on train' },
        })
        fireEvent.click(
            screen.getByRole('button', { name: /back to dashboard/i })
        )

        // Dashboard should accurately reflect 01 pending sync (NOT 00!) and Pending sync badge
        await waitFor(() => {
            const pendingCard = screen
                .getByText('Pending Sync')
                .closest('div')?.parentElement
            expect(pendingCard).toBeTruthy()
            expect(within(pendingCard!).getByText('01')).toBeInTheDocument()
            expect(screen.getByText('Pending sync')).toBeInTheDocument()
        })

        expect(useSyncQueueStore.getState().items).toHaveLength(1)
        expect(useSyncQueueStore.getState().items[0]?.baseServerVersion).toBe(4)

        // Reconnect online -> automatic listener triggers flushSyncQueue()
        setNavigatorOnline(true)
        await act(async () => {
            window.dispatchEvent(new Event('online'))
        })

        await waitFor(() => {
            expect(useSyncQueueStore.getState().items).toHaveLength(0)
        })

        await waitFor(() => {
            expect(screen.getByText('v5')).toBeInTheDocument()
        })

        expect(
            useWorkspaceStore
                .getState()
                .workspaces.find((w) => w.id === wsId)?.currentServerVersion
        ).toBe(5)

        stopListeners()
    })

    it('flushes queued workspace creation, snapshot creation, and state sync in dependency order', async () => {
        const wsId = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'
        const snapId = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'
        const callOrder: string[] = []

        useWorkspaceStore.setState({
            workspaces: [
                {
                    id: wsId,
                    name: 'Offline Created Board',
                    description: 'Created offline',
                    dashboardId: 'sales-analytics',
                    currentServerVersion: 0,
                    schemaVersion: 1,
                    role: 'OWNER',
                    updatedAt: '2026-12-02T10:00:00',
                    isDemo: false,
                    syncStatus: 'pending',
                },
            ],
        })

        useWorkspaceStateStore.setState({
            sessions: {
                [wsId]: {
                    period: '12',
                    notes: 'Latest state',
                    scrollY: 100,
                    lastSaved: '2026-12-02T10:02:00',
                    baseServerVersion: 0,
                    localRevision: 2,
                    dirty: true,
                },
            },
            snapshots: [
                {
                    id: snapId,
                    workspaceId: wsId,
                    period: '6',
                    notes: 'Offline checkpoint',
                    scrollY: 20,
                    createdAt: '2026-12-02T10:01:00',
                    reason: 'manual',
                    syncStatus: 'pending',
                },
            ],
        })

        // Deliberately enqueue in reverse order
        useSyncQueueStore.getState().enqueueStateSync(wsId, {
            baseServerVersion: 0,
            localRevision: 2,
            schemaVersion: 1,
            payload: { period: '12', notes: 'Latest state', scrollY: 100 },
        })
        useSyncQueueStore.getState().enqueueSnapshotCreate(wsId, snapId, 0)
        useSyncQueueStore.getState().enqueueWorkspaceCreate(wsId, {
            name: 'Offline Created Board',
            description: 'Created offline',
        })

        fetchMock.mockImplementation(async (input, init) => {
            const url = String(input)
            if (url.endsWith('/v1/workspaces') && init?.method === 'POST') {
                callOrder.push('CREATE_WORKSPACE')
                return jsonResponse(
                    {
                        id: wsId,
                        name: 'Offline Created Board',
                        dashboardId: 'sales-analytics',
                        clientSlug: 'offline-created-board',
                        currentServerVersion: 0,
                        schemaVersion: 1,
                        role: 'OWNER',
                        createdAt: '2026-12-02T10:00:00',
                        updatedAt: '2026-12-02T10:00:00',
                    },
                    201
                )
            }
            if (url.endsWith(`/v1/workspaces/${wsId}/snapshots`)) {
                callOrder.push('CREATE_SNAPSHOT')
                return jsonResponse(
                    {
                        id: snapId,
                        workspaceId: wsId,
                        serverVersion: 1,
                        schemaVersion: 1,
                        snapshotJson: {
                            period: '6',
                            notes: 'Offline checkpoint',
                            scrollY: 20,
                        },
                        reason: 'manual',
                        createdByUserId: mockUser.id,
                        deviceSessionId: mockAuthResponse.sessionId,
                        createdAt: '2026-12-02T10:01:00',
                    },
                    201
                )
            }
            if (url.endsWith(`/v1/workspaces/${wsId}/sync`)) {
                callOrder.push('SYNC_STATE')
                const body = JSON.parse(String(init?.body)) as {
                    idempotencyKey: string
                    baseServerVersion: number
                    localRevision: number
                    schemaVersion: number
                    snapshotJson: Record<string, unknown>
                }
                // Note: baseServerVersion should have bumped to 1 after CREATE_SNAPSHOT!
                expect(body.baseServerVersion).toBe(1)
                return jsonResponse({
                    syncOperationId: 'cccccccc-cccc-cccc-cccc-cccccccccccc',
                    workspaceId: wsId,
                    idempotencyKey: body.idempotencyKey,
                    outcome: 'SUCCESS',
                    responseStatus: 200,
                    baseServerVersion: body.baseServerVersion,
                    localRevision: body.localRevision,
                    resultingServerVersion: 2,
                    schemaVersion: 1,
                    snapshotId: 'dddddddd-dddd-dddd-dddd-dddddddddddd',
                    snapshot: {
                        id: 'dddddddd-dddd-dddd-dddd-dddddddddddd',
                        workspaceId: wsId,
                        serverVersion: 2,
                        schemaVersion: 1,
                        snapshotJson: body.snapshotJson,
                        reason: 'sync',
                        createdByUserId: mockUser.id,
                        deviceSessionId: mockAuthResponse.sessionId,
                        createdAt: '2026-12-02T10:05:00',
                    },
                    conflict: null,
                    createdAt: '2026-12-02T10:05:00',
                })
            }
            return jsonResponse({}, 404)
        })

        await flushSyncQueue()

        expect(callOrder).toEqual([
            'CREATE_WORKSPACE',
            'CREATE_SNAPSHOT',
            'SYNC_STATE',
        ])
        expect(useSyncQueueStore.getState().items).toHaveLength(0)
        expect(
            useWorkspaceStore.getState().workspaces[0]?.currentServerVersion
        ).toBe(2)
    })

    it('handles HTTP 409 sync conflict and lets the user resolve it with MERGE', async () => {
        const wsId = 'eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee'
        const conflictId = 'ffffffff-ffff-ffff-ffff-ffffffffffff'

        const openConflict: ConflictResponse = {
            id: conflictId,
            workspaceId: wsId,
            syncOperationId: '12121212-1212-1212-1212-121212121212',
            baseServerVersion: 4,
            serverVersion: 5,
            serverSnapshotId: '13131313-1313-1313-1313-131313131313',
            serverSnapshotJson: {
                period: '12',
                notes: 'Notes updated from another device',
                scrollY: 140,
            },
            clientSnapshotJson: {
                period: '6',
                notes: 'Offline notes edited on this laptop',
                scrollY: 0,
            },
            status: 'OPEN',
            resolutionStrategy: null,
            resolvedSnapshotId: null,
            resolvedByUserId: null,
            createdAt: '2026-12-02T11:30:00',
            resolvedAt: null,
        }

        const wsResponse: WorkspaceResponse = {
            id: wsId,
            name: 'Shared Strategy',
            dashboardId: 'sales-analytics',
            clientSlug: 'shared-strategy',
            currentServerVersion: 4,
            schemaVersion: 1,
            role: 'OWNER',
            createdAt: '2026-12-01T10:00:00',
            updatedAt: '2026-12-02T10:00:00',
        }

        useWorkspaceStore.setState({
            workspaces: [
                {
                    id: wsId,
                    name: 'Shared Strategy',
                    description: 'sales-analytics · shared-strategy',
                    dashboardId: 'sales-analytics',
                    clientSlug: 'shared-strategy',
                    currentServerVersion: 4,
                    schemaVersion: 1,
                    role: 'OWNER',
                    updatedAt: '2026-12-02T10:00:00',
                    isDemo: false,
                    syncStatus: 'synced',
                },
            ],
        })

        useWorkspaceStateStore.setState({
            sessions: {
                [wsId]: {
                    period: '6',
                    notes: 'Offline notes edited on this laptop',
                    scrollY: 0,
                    lastSaved: '2026-12-02T11:20:00',
                    baseServerVersion: 4,
                    localRevision: 1,
                    dirty: true,
                },
            },
            snapshots: [],
        })

        useSyncQueueStore.getState().enqueueStateSync(wsId, {
            baseServerVersion: 4,
            localRevision: 1,
            schemaVersion: 1,
            payload: {
                period: '6',
                notes: 'Offline notes edited on this laptop',
                scrollY: 0,
            },
        })

        const resolvedSnapshot: WorkspaceSnapshotResponse = {
            id: '14141414-1414-1414-1414-141414141414',
            workspaceId: wsId,
            serverVersion: 6,
            schemaVersion: 1,
            snapshotJson: {
                period: '6',
                notes: 'Combined server + local notes',
                scrollY: 0,
            },
            reason: 'conflict_merge',
            createdByUserId: mockUser.id,
            deviceSessionId: mockAuthResponse.sessionId,
            createdAt: '2026-12-02T11:35:00',
        }

        fetchMock.mockImplementation(async (input, init) => {
            const url = String(input)
            if (url.endsWith(`/v1/workspaces/${wsId}/sync`)) {
                const syncConflictResponse: SyncResponse = {
                    syncOperationId: openConflict.syncOperationId!,
                    workspaceId: wsId,
                    idempotencyKey: 'sync-key-1',
                    outcome: 'CONFLICT',
                    responseStatus: 409,
                    baseServerVersion: 4,
                    localRevision: 1,
                    resultingServerVersion: 5,
                    schemaVersion: 1,
                    snapshotId: openConflict.serverSnapshotId,
                    snapshot: null,
                    conflict: openConflict,
                    createdAt: '2026-12-02T11:30:00',
                }
                return jsonResponse(syncConflictResponse, 409)
            }
            if (
                url.endsWith(
                    `/v1/workspaces/${wsId}/conflicts/${conflictId}/resolve`
                )
            ) {
                const body = JSON.parse(String(init?.body)) as {
                    strategy: string
                    mergedSnapshotJson: { notes?: string }
                }
                expect(body.strategy).toBe('MERGE')
                return jsonResponse({
                    ...openConflict,
                    status: 'RESOLVED',
                    resolutionStrategy: 'MERGE',
                    resolvedSnapshotId: resolvedSnapshot.id,
                    resolvedByUserId: mockUser.id,
                    resolvedAt: '2026-12-02T11:35:00',
                })
            }
            if (
                url.endsWith(
                    `/v1/workspaces/${wsId}/snapshots/${resolvedSnapshot.id}`
                )
            ) {
                return jsonResponse(resolvedSnapshot)
            }
            if (url.includes(`/v1/workspaces/${wsId}/conflicts`)) {
                return jsonResponse({
                    content: [],
                    page: 0,
                    size: 20,
                    totalElements: 0,
                    totalPages: 0,
                })
            }
            if (url.includes(`/v1/workspaces/${wsId}/snapshots`)) {
                return jsonResponse({
                    content: [],
                    page: 0,
                    size: 20,
                    totalElements: 0,
                    totalPages: 0,
                })
            }
            if (url.endsWith(`/v1/workspaces/${wsId}`)) {
                return jsonResponse(wsResponse)
            }
            return jsonResponse({}, 404)
        })

        renderAppAt([`/workspace/${wsId}`])

        await waitFor(() => {
            expect(screen.getByText('Shared Strategy')).toBeInTheDocument()
        })

        // Trigger manual Sync Now -> server responds 409 CONFLICT
        fireEvent.click(screen.getByRole('button', { name: /sync now/i }))

        await waitFor(() => {
            expect(
                screen.getByText(/sync conflict detected \(server v5 vs base v4\)/i)
            ).toBeInTheDocument()
        })

        expect(
            screen.getAllByText('Notes updated from another device').length
        ).toBeGreaterThanOrEqual(1)
        expect(
            screen.getAllByText('Offline notes edited on this laptop').length
        ).toBeGreaterThanOrEqual(1)

        // Resolve conflict with MERGE
        fireEvent.click(screen.getByRole('button', { name: /merge & save/i }))

        await waitFor(() => {
            expect(
                screen.queryByText(/sync conflict detected/i)
            ).not.toBeInTheDocument()
        })

        expect(screen.getByText('Server v6')).toBeInTheDocument()
        expect(useSyncQueueStore.getState().items).toHaveLength(0)
        expect(
            useSyncQueueStore.getState().conflictsByWorkspace[wsId] ?? []
        ).toHaveLength(0)
    })

    it('regression 1: empty queue flush resets lock so a newly enqueued SYNC_STATE item flushes cleanly', async () => {
        const wsId = '10101010-1010-1010-1010-101010101010'
        useWorkspaceStore.setState({
            workspaces: [
                {
                    id: wsId,
                    name: 'Empty First WS',
                    description: 'Test',
                    dashboardId: 'sales-analytics',
                    currentServerVersion: 4,
                    schemaVersion: 1,
                    role: 'OWNER',
                    updatedAt: '2026-12-02T10:00:00',
                    isDemo: false,
                    syncStatus: 'synced',
                },
            ],
        })

        let syncCalls = 0
        fetchMock.mockImplementation(async (input, init) => {
            const url = String(input)
            if (url.endsWith(`/v1/workspaces/${wsId}/sync`)) {
                syncCalls += 1
                const body = JSON.parse(String(init?.body)) as {
                    idempotencyKey: string
                    baseServerVersion: number
                    localRevision: number
                    snapshotJson: Record<string, unknown>
                }
                return jsonResponse({
                    syncOperationId: '20202020-2020-2020-2020-202020202020',
                    workspaceId: wsId,
                    idempotencyKey: body.idempotencyKey,
                    outcome: 'SUCCESS',
                    responseStatus: 200,
                    baseServerVersion: body.baseServerVersion,
                    localRevision: body.localRevision,
                    resultingServerVersion: 5,
                    schemaVersion: 1,
                    snapshotId: '30303030-3030-3030-3030-303030303030',
                    snapshot: {
                        id: '30303030-3030-3030-3030-303030303030',
                        workspaceId: wsId,
                        serverVersion: 5,
                        schemaVersion: 1,
                        snapshotJson: body.snapshotJson,
                        reason: 'sync',
                        createdByUserId: mockUser.id,
                        deviceSessionId: mockAuthResponse.sessionId,
                        createdAt: '2026-12-02T12:00:00',
                    },
                    conflict: null,
                    createdAt: '2026-12-02T12:00:00',
                })
            }
            return jsonResponse({}, 404)
        })

        // First flush on an empty queue hits the empty-queue early return
        await flushSyncQueue()
        expect(syncCalls).toBe(0)
        expect(useSyncQueueStore.getState().isProcessing).toBe(false)

        // Enqueue a valid SYNC_STATE item and flush again
        useSyncQueueStore.getState().enqueueStateSync(wsId, {
            baseServerVersion: 4,
            localRevision: 76,
            schemaVersion: 1,
            payload: { period: '6', notes: 'After empty flush', scrollY: 0 },
        })

        await flushSyncQueue()

        expect(syncCalls).toBe(1)
        expect(useSyncQueueStore.getState().items).toHaveLength(0)
        expect(
            useWorkspaceStore.getState().workspaces[0]?.currentServerVersion
        ).toBe(5)
    })

    it('regression 2: offline flush does not wedge lock and reconnect automatically resumes pending sync', async () => {
        const wsId = '40404040-4040-4040-4040-404040404040'
        useWorkspaceStore.setState({
            workspaces: [
                {
                    id: wsId,
                    name: 'Offline Resume WS',
                    description: 'Test',
                    dashboardId: 'sales-analytics',
                    currentServerVersion: 4,
                    schemaVersion: 1,
                    role: 'OWNER',
                    updatedAt: '2026-12-02T10:00:00',
                    isDemo: false,
                    syncStatus: 'synced',
                },
            ],
        })

        useSyncQueueStore.getState().enqueueStateSync(wsId, {
            baseServerVersion: 4,
            localRevision: 76,
            schemaVersion: 1,
            payload: { period: '6', notes: 'Queued offline note', scrollY: 10 },
        })

        let syncCalls = 0
        fetchMock.mockImplementation(async (input, init) => {
            const url = String(input)
            if (url.endsWith(`/v1/workspaces/${wsId}/sync`)) {
                syncCalls += 1
                const body = JSON.parse(String(init?.body)) as {
                    idempotencyKey: string
                    baseServerVersion: number
                    localRevision: number
                    snapshotJson: Record<string, unknown>
                }
                return jsonResponse({
                    syncOperationId: '50505050-5050-5050-5050-505050505050',
                    workspaceId: wsId,
                    idempotencyKey: body.idempotencyKey,
                    outcome: 'SUCCESS',
                    responseStatus: 200,
                    baseServerVersion: body.baseServerVersion,
                    localRevision: body.localRevision,
                    resultingServerVersion: 5,
                    schemaVersion: 1,
                    snapshotId: '60606060-6060-6060-6060-606060606060',
                    snapshot: {
                        id: '60606060-6060-6060-6060-606060606060',
                        workspaceId: wsId,
                        serverVersion: 5,
                        schemaVersion: 1,
                        snapshotJson: body.snapshotJson,
                        reason: 'sync',
                        createdByUserId: mockUser.id,
                        deviceSessionId: mockAuthResponse.sessionId,
                        createdAt: '2026-12-02T12:10:00',
                    },
                    conflict: null,
                    createdAt: '2026-12-02T12:10:00',
                })
            }
            return jsonResponse({}, 404)
        })

        setNavigatorOnline(false)
        const stopListeners = startAutoSyncListeners()

        // Explicit flush while offline must leave item untouched and not wedge activeFlushPromise
        await flushSyncQueue()
        expect(syncCalls).toBe(0)
        expect(useSyncQueueStore.getState().items).toHaveLength(1)
        expect(useSyncQueueStore.getState().items[0]?.attempts).toBe(0)

        // Browser reconnects -> online listener automatically resumes synchronization
        setNavigatorOnline(true)
        await act(async () => {
            window.dispatchEvent(new Event('online'))
        })

        await waitFor(() => {
            expect(syncCalls).toBe(1)
            expect(useSyncQueueStore.getState().items).toHaveLength(0)
        })

        stopListeners()
    })

    it('regression 3: delays sync until auth is ready and processes queue once authenticated', async () => {
        const wsId = '70707070-7070-7070-7070-707070707070'
        useWorkspaceStore.setState({
            workspaces: [
                {
                    id: wsId,
                    name: 'Auth Wait WS',
                    description: 'Test',
                    dashboardId: 'sales-analytics',
                    currentServerVersion: 4,
                    schemaVersion: 1,
                    role: 'OWNER',
                    updatedAt: '2026-12-02T10:00:00',
                    isDemo: false,
                    syncStatus: 'synced',
                },
            ],
        })

        useSyncQueueStore.getState().enqueueStateSync(wsId, {
            baseServerVersion: 4,
            localRevision: 76,
            schemaVersion: 1,
            payload: { period: '6', notes: 'Waiting for auth', scrollY: 0 },
        })

        let syncCalls = 0
        fetchMock.mockImplementation(async (input, init) => {
            const url = String(input)
            if (url.endsWith(`/v1/workspaces/${wsId}/sync`)) {
                syncCalls += 1
                const body = JSON.parse(String(init?.body)) as {
                    idempotencyKey: string
                    baseServerVersion: number
                    localRevision: number
                    snapshotJson: Record<string, unknown>
                }
                return jsonResponse({
                    syncOperationId: '80808080-8080-8080-8080-808080808080',
                    workspaceId: wsId,
                    idempotencyKey: body.idempotencyKey,
                    outcome: 'SUCCESS',
                    responseStatus: 200,
                    baseServerVersion: body.baseServerVersion,
                    localRevision: body.localRevision,
                    resultingServerVersion: 5,
                    schemaVersion: 1,
                    snapshotId: '90909090-9090-9090-9090-909090909090',
                    snapshot: {
                        id: '90909090-9090-9090-9090-909090909090',
                        workspaceId: wsId,
                        serverVersion: 5,
                        schemaVersion: 1,
                        snapshotJson: body.snapshotJson,
                        reason: 'sync',
                        createdByUserId: mockUser.id,
                        deviceSessionId: mockAuthResponse.sessionId,
                        createdAt: '2026-12-02T12:15:00',
                    },
                    conflict: null,
                    createdAt: '2026-12-02T12:15:00',
                })
            }
            return jsonResponse({}, 404)
        })

        // Simulate startup before auth bootstrap finishes (initially unauthenticated)
        useAuthStore.setState({
            accessToken: null,
            refreshToken: null,
            user: null,
            isAuthenticated: false,
            isBootstrapping: true,
        })

        const pendingFlush = flushSyncQueue()
        await new Promise((resolve) => setTimeout(resolve, 15))
        expect(syncCalls).toBe(0)

        // Bootstrap finishes unauthenticated -> early return without wedging future flushes
        useAuthStore.setState({ isBootstrapping: false, isAuthenticated: false })
        await pendingFlush
        expect(syncCalls).toBe(0)
        expect(useSyncQueueStore.getState().items).toHaveLength(1)

        // User/auth refresh completes -> next flush succeeds
        useAuthStore.getState().setSessionFromAuthResponse(mockAuthResponse)
        await flushSyncQueue()
        expect(syncCalls).toBe(1)
        expect(useSyncQueueStore.getState().items).toHaveLength(0)
    })

    it('regression 3b: App auth bootstrap automatically triggers pending sync after token refresh without manual Sync Now', async () => {
        const wsId = '71717171-7171-7171-7171-717171717171'
        const serverWorkspace: WorkspaceResponse = {
            id: wsId,
            name: 'Auto Auth Sync WS',
            dashboardId: 'sales-analytics',
            clientSlug: 'auto-auth-sync',
            currentServerVersion: 4,
            schemaVersion: 1,
            role: 'OWNER',
            createdAt: '2026-12-01T10:00:00',
            updatedAt: '2026-12-02T10:00:00',
        }

        useWorkspaceStore.setState({
            workspaces: [
                {
                    id: wsId,
                    name: 'Auto Auth Sync WS',
                    description: 'sales-analytics · auto-auth-sync',
                    dashboardId: 'sales-analytics',
                    clientSlug: 'auto-auth-sync',
                    currentServerVersion: 4,
                    schemaVersion: 1,
                    role: 'OWNER',
                    updatedAt: '2026-12-02T10:00:00',
                    isDemo: false,
                    syncStatus: 'synced',
                },
            ],
        })

        useSyncQueueStore.getState().enqueueStateSync(wsId, {
            baseServerVersion: 4,
            localRevision: 76,
            schemaVersion: 1,
            payload: { period: '6', notes: 'Auto-synced after refresh', scrollY: 0 },
        })

        // Simulate reload with expired accessToken and valid refreshToken
        useAuthStore.setState({
            accessToken: 'expired-jwt',
            refreshToken: 'valid-refresh',
            sessionId: mockAuthResponse.sessionId,
            user: mockUser,
            isAuthenticated: true,
            isBootstrapping: true,
            hasBootstrapped: false,
        })

        const callSequence: string[] = []
        let syncAuthHeader: string | undefined

        fetchMock.mockImplementation(async (input, init) => {
            const url = String(input)
            const authHeader = (init?.headers as Record<string, string>)?.[
                'Authorization'
            ]

            if (url.endsWith('/v1/auth/me')) {
                if (authHeader === 'Bearer expired-jwt') {
                    callSequence.push('me:401')
                    return jsonResponse(
                        {
                            status: 401,
                            error: 'Unauthorized',
                            message: 'JWT expired',
                            path: '/api/v1/auth/me',
                            timestamp: '2026-12-02T12:00:00Z',
                        },
                        401
                    )
                }
                callSequence.push('me:200')
                return jsonResponse(mockUser, 200)
            }

            if (url.endsWith('/v1/auth/refresh')) {
                callSequence.push('refresh:200')
                return jsonResponse(mockAuthResponse, 200)
            }

            if (url.endsWith(`/v1/workspaces/${wsId}/sync`)) {
                callSequence.push('sync:200')
                syncAuthHeader = authHeader
                const body = JSON.parse(String(init?.body)) as {
                    idempotencyKey: string
                    baseServerVersion: number
                    localRevision: number
                    snapshotJson: Record<string, unknown>
                }
                return jsonResponse({
                    syncOperationId: '81818181-8181-8181-8181-818181818181',
                    workspaceId: wsId,
                    idempotencyKey: body.idempotencyKey,
                    outcome: 'SUCCESS',
                    responseStatus: 200,
                    baseServerVersion: body.baseServerVersion,
                    localRevision: body.localRevision,
                    resultingServerVersion: 5,
                    schemaVersion: 1,
                    snapshotId: '91919191-9191-9191-9191-919191919191',
                    snapshot: {
                        id: '91919191-9191-9191-9191-919191919191',
                        workspaceId: wsId,
                        serverVersion: 5,
                        schemaVersion: 1,
                        snapshotJson: body.snapshotJson,
                        reason: 'sync',
                        createdByUserId: mockUser.id,
                        deviceSessionId: mockAuthResponse.sessionId,
                        createdAt: '2026-12-02T12:18:00',
                    },
                    conflict: null,
                    createdAt: '2026-12-02T12:18:00',
                })
            }

            if (url.includes('/v1/workspaces')) {
                return jsonResponse({
                    content: [
                        {
                            ...serverWorkspace,
                            currentServerVersion: 5,
                        },
                    ],
                    page: 0,
                    size: 12,
                    totalElements: 1,
                    totalPages: 1,
                })
            }

            return jsonResponse({}, 404)
        })

        window.history.pushState({}, '', '/')
        render(<App />)

        // Without calling flushSyncQueue() manually or clicking Sync Now,
        // App bootstrap finishes (/auth/refresh -> /auth/me) and automatically uploads the queued item
        await waitFor(() => {
            expect(callSequence).toContain('sync:200')
            expect(useSyncQueueStore.getState().items).toHaveLength(0)
        })

        expect(syncAuthHeader).toBe(`Bearer ${mockAuthResponse.accessToken}`)
        expect(callSequence.indexOf('refresh:200')).toBeLessThan(
            callSequence.indexOf('sync:200')
        )
        expect(callSequence.indexOf('me:200')).toBeLessThan(
            callSequence.indexOf('sync:200')
        )
        expect(
            useWorkspaceStore.getState().workspaces[0]?.currentServerVersion
        ).toBe(5)
    })

    it('regression 4: deduplicates concurrent flushes and preserves pending reflush requested during an active flush', async () => {
        const wsId = '12121212-3434-5656-7878-909090909090'
        useWorkspaceStore.setState({
            workspaces: [
                {
                    id: wsId,
                    name: 'Single Flight WS',
                    description: 'Test',
                    dashboardId: 'sales-analytics',
                    currentServerVersion: 4,
                    schemaVersion: 1,
                    role: 'OWNER',
                    updatedAt: '2026-12-02T10:00:00',
                    isDemo: false,
                    syncStatus: 'synced',
                },
            ],
        })

        useSyncQueueStore.getState().enqueueStateSync(wsId, {
            baseServerVersion: 4,
            localRevision: 1,
            schemaVersion: 1,
            payload: { period: '6', notes: 'Revision 1', scrollY: 0 },
        })

        let resolveFirstSync: ((res: Response) => void) | null = null
        const sentRevisions: number[] = []

        fetchMock.mockImplementation(async (input, init) => {
            const url = String(input)
            if (url.endsWith(`/v1/workspaces/${wsId}/sync`)) {
                const body = JSON.parse(String(init?.body)) as {
                    idempotencyKey: string
                    baseServerVersion: number
                    localRevision: number
                    snapshotJson: Record<string, unknown>
                }
                sentRevisions.push(body.localRevision)

                const nextVersion = body.localRevision === 1 ? 5 : 6
                const payload: SyncResponse = {
                    syncOperationId: `sync-op-${nextVersion}`,
                    workspaceId: wsId,
                    idempotencyKey: body.idempotencyKey,
                    outcome: 'SUCCESS',
                    responseStatus: 200,
                    baseServerVersion: body.baseServerVersion,
                    localRevision: body.localRevision,
                    resultingServerVersion: nextVersion,
                    schemaVersion: 1,
                    snapshotId: `snap-${nextVersion}`,
                    snapshot: {
                        id: `snap-${nextVersion}`,
                        workspaceId: wsId,
                        serverVersion: nextVersion,
                        schemaVersion: 1,
                        snapshotJson: body.snapshotJson,
                        reason: 'sync',
                        createdByUserId: mockUser.id,
                        deviceSessionId: mockAuthResponse.sessionId,
                        createdAt: '2026-12-02T12:20:00',
                    },
                    conflict: null,
                    createdAt: '2026-12-02T12:20:00',
                }

                if (body.localRevision === 1) {
                    return await new Promise<Response>((resolve) => {
                        resolveFirstSync = resolve
                    })
                }
                return jsonResponse(payload, 200)
            }
            return jsonResponse({}, 404)
        })

        // Start flush #1 (holds on first fetch)
        const flush1 = flushSyncQueue()
        await waitFor(() => {
            expect(sentRevisions).toEqual([1])
        })

        // Enqueue a newer edit while flush #1 is in-flight and invoke multiple concurrent flushes
        useSyncQueueStore.getState().enqueueStateSync(wsId, {
            baseServerVersion: 4,
            localRevision: 2,
            schemaVersion: 1,
            payload: { period: '6', notes: 'Revision 2', scrollY: 20 },
        })
        const flush2 = flushSyncQueue()
        const flush3 = flushSyncQueue()

        // No duplicate concurrent POST while flush #1 is in-flight
        expect(sentRevisions).toEqual([1])

        // Finish flush #1 -> triggers queued reflush for Revision 2
        resolveFirstSync!(
            jsonResponse({
                syncOperationId: 'sync-op-5',
                workspaceId: wsId,
                idempotencyKey: 'k1',
                outcome: 'SUCCESS',
                responseStatus: 200,
                baseServerVersion: 4,
                localRevision: 1,
                resultingServerVersion: 5,
                schemaVersion: 1,
                snapshotId: 'snap-5',
                snapshot: {
                    id: 'snap-5',
                    workspaceId: wsId,
                    serverVersion: 5,
                    schemaVersion: 1,
                    snapshotJson: { period: '6', notes: 'Revision 1', scrollY: 0 },
                    reason: 'sync',
                    createdByUserId: mockUser.id,
                    deviceSessionId: mockAuthResponse.sessionId,
                    createdAt: '2026-12-02T12:20:00',
                },
                conflict: null,
                createdAt: '2026-12-02T12:20:00',
            })
        )

        await Promise.all([flush1, flush2, flush3])

        await waitFor(() => {
            expect(sentRevisions).toEqual([1, 2])
            expect(useSyncQueueStore.getState().items).toHaveLength(0)
        })
        expect(
            useWorkspaceStore.getState().workspaces[0]?.currentServerVersion
        ).toBe(6)
    })

    it('regression 5: retains pending item and retry metadata on failed sync, then succeeds on retry', async () => {
        const wsId = 'abababab-cdcd-efef-1212-343434343434'
        useWorkspaceStore.setState({
            workspaces: [
                {
                    id: wsId,
                    name: 'Retry Retention WS',
                    description: 'Test',
                    dashboardId: 'sales-analytics',
                    currentServerVersion: 4,
                    schemaVersion: 1,
                    role: 'OWNER',
                    updatedAt: '2026-12-02T10:00:00',
                    isDemo: false,
                    syncStatus: 'synced',
                },
            ],
        })

        useSyncQueueStore.getState().enqueueStateSync(wsId, {
            baseServerVersion: 4,
            localRevision: 76,
            schemaVersion: 1,
            payload: { period: '6', notes: 'Preserved user draft', scrollY: 55 },
        })
        const originalKey =
            useSyncQueueStore.getState().items[0]?.idempotencyKey

        let failNext = true
        fetchMock.mockImplementation(async (input, init) => {
            const url = String(input)
            if (url.endsWith(`/v1/workspaces/${wsId}/sync`)) {
                if (failNext) {
                    throw new TypeError('Temporary network failure')
                }
                const body = JSON.parse(String(init?.body)) as {
                    idempotencyKey: string
                    baseServerVersion: number
                    localRevision: number
                    snapshotJson: Record<string, unknown>
                }
                expect(body.idempotencyKey).toBe(originalKey)
                return jsonResponse({
                    syncOperationId: 'dededede-dede-dede-dede-dededededede',
                    workspaceId: wsId,
                    idempotencyKey: body.idempotencyKey,
                    outcome: 'SUCCESS',
                    responseStatus: 200,
                    baseServerVersion: body.baseServerVersion,
                    localRevision: body.localRevision,
                    resultingServerVersion: 5,
                    schemaVersion: 1,
                    snapshotId: 'fefefefe-fefe-fefe-fefe-fefefefefefe',
                    snapshot: {
                        id: 'fefefefe-fefe-fefe-fefe-fefefefefefe',
                        workspaceId: wsId,
                        serverVersion: 5,
                        schemaVersion: 1,
                        snapshotJson: body.snapshotJson,
                        reason: 'sync',
                        createdByUserId: mockUser.id,
                        deviceSessionId: mockAuthResponse.sessionId,
                        createdAt: '2026-12-02T12:25:00',
                    },
                    conflict: null,
                    createdAt: '2026-12-02T12:25:00',
                })
            }
            return jsonResponse({}, 404)
        })

        // Attempt 1 fails with network error -> item stays pending with attempts=1 and preserved payload/key
        await flushSyncQueue()
        expect(useSyncQueueStore.getState().items).toHaveLength(1)
        expect(useSyncQueueStore.getState().items[0]).toMatchObject({
            status: 'pending',
            attempts: 1,
            idempotencyKey: originalKey,
            payload: {
                period: '6',
                notes: 'Preserved user draft',
                scrollY: 55,
            },
        })

        // Attempt 2 succeeds with same idempotency key
        failNext = false
        await flushSyncQueue()
        expect(useSyncQueueStore.getState().items).toHaveLength(0)
        expect(
            useWorkspaceStore.getState().workspaces[0]?.currentServerVersion
        ).toBe(5)
    })

    it('regression 6: debounced offline Analyst Notes edit persists SYNC_STATE across rehydrate and syncs on reconnect', async () => {
        const wsId = 'cdcdcdcd-1111-2222-3333-444444444444'
        const serverWorkspace: WorkspaceResponse = {
            id: wsId,
            name: 'FlowBack Demo Workspace',
            dashboardId: 'sales-analytics',
            clientSlug: 'flowback-demo',
            currentServerVersion: 15,
            schemaVersion: 1,
            role: 'OWNER',
            createdAt: '2026-12-01T10:00:00',
            updatedAt: '2026-12-02T10:00:00',
        }

        useWorkspaceStore.setState({
            workspaces: [
                {
                    id: wsId,
                    name: 'FlowBack Demo Workspace',
                    description: 'sales-analytics · flowback-demo',
                    dashboardId: 'sales-analytics',
                    clientSlug: 'flowback-demo',
                    currentServerVersion: 15,
                    schemaVersion: 1,
                    role: 'OWNER',
                    updatedAt: '2026-12-02T10:00:00',
                    isDemo: false,
                    syncStatus: 'synced',
                },
            ],
        })

        let networkDown = true
        fetchMock.mockImplementation(async (input, init) => {
            const url = String(input)
            if (url.includes(`/v1/workspaces/${wsId}/conflicts`)) {
                return jsonResponse({
                    content: [],
                    page: 0,
                    size: 20,
                    totalElements: 0,
                    totalPages: 0,
                })
            }
            if (url.includes(`/v1/workspaces/${wsId}/snapshots`)) {
                return jsonResponse({
                    content: [],
                    page: 0,
                    size: 20,
                    totalElements: 0,
                    totalPages: 0,
                })
            }
            if (url.endsWith(`/v1/workspaces/${wsId}/sync`)) {
                if (networkDown) {
                    throw new TypeError('Offline')
                }
                const body = JSON.parse(String(init?.body)) as {
                    idempotencyKey: string
                    baseServerVersion: number
                    localRevision: number
                    snapshotJson: Record<string, unknown>
                }
                return jsonResponse({
                    syncOperationId: 'eeee1111-2222-3333-4444-555555555555',
                    workspaceId: wsId,
                    idempotencyKey: body.idempotencyKey,
                    outcome: 'SUCCESS',
                    responseStatus: 200,
                    baseServerVersion: body.baseServerVersion,
                    localRevision: body.localRevision,
                    resultingServerVersion: 16,
                    schemaVersion: 1,
                    snapshotId: 'ffff1111-2222-3333-4444-555555555555',
                    snapshot: {
                        id: 'ffff1111-2222-3333-4444-555555555555',
                        workspaceId: wsId,
                        serverVersion: 16,
                        schemaVersion: 1,
                        snapshotJson: body.snapshotJson,
                        reason: 'sync',
                        createdByUserId: mockUser.id,
                        deviceSessionId: mockAuthResponse.sessionId,
                        createdAt: '2026-12-03T10:00:00',
                    },
                    conflict: null,
                    createdAt: '2026-12-03T10:00:00',
                })
            }
            if (url.endsWith(`/v1/workspaces/${wsId}`)) {
                if (networkDown) {
                    throw new TypeError('Offline')
                }
                return jsonResponse(serverWorkspace)
            }
            if (url.includes('/v1/workspaces')) {
                if (networkDown) {
                    throw new TypeError('Offline')
                }
                return jsonResponse({
                    content: [
                        {
                            ...serverWorkspace,
                            currentServerVersion: 16,
                        },
                    ],
                    page: 0,
                    size: 12,
                    totalElements: 1,
                    totalPages: 1,
                })
            }
            return jsonResponse({}, 404)
        })

        setNavigatorOnline(false)
        const stopListeners = startAutoSyncListeners()

        const view = renderAppAt([`/workspace/${wsId}`])

        await waitFor(() => {
            expect(
                screen.getByText('FlowBack Demo Workspace')
            ).toBeInTheDocument()
        })

        // Edit Analyst Notes while offline and let the 450ms debounce persist to IndexedDB
        fireEvent.change(screen.getByLabelText(/analyst notes/i), {
            target: { value: 'Offline sync test - December 3' },
        })

        await waitFor(
            () => {
                expect(useSyncQueueStore.getState().items).toHaveLength(1)
            },
            { timeout: 2000 }
        )

        const queued = useSyncQueueStore.getState().items[0]!
        expect(queued).toMatchObject({
            type: 'SYNC_STATE',
            workspaceId: wsId,
            status: 'pending',
            baseServerVersion: 15,
            localRevision: 1,
            payload: {
                notes: 'Offline sync test - December 3',
            },
        })
        expect(queued.idempotencyKey).toBeTruthy()
        expect(useWorkspaceStateStore.getState().sessions[wsId]).toMatchObject({
            notes: 'Offline sync test - December 3',
            dirty: true,
            localRevision: 1,
            baseServerVersion: 15,
        })

        // Allow async IndexedDB setItem write to complete, then verify persisted raw JSON in flowback-sync-queue
        await waitFor(async () => {
            const raw = await indexedDbStorage.getItem(SYNC_QUEUE_STORAGE_KEY)
            expect(typeof raw).toBe('string')
            const parsed = JSON.parse(raw as string) as {
                state: { items: Array<{ workspaceId: string; localRevision: number }> }
            }
            expect(parsed.state.items).toHaveLength(1)
            expect(parsed.state.items[0]?.workspaceId).toBe(wsId)
        })

        // Simulate reload / rehydration from IndexedDB while still offline without clearing IndexedDB
        view.unmount()
        await useSyncQueueStore.persist.rehydrate()
        await useWorkspaceStateStore.persist.rehydrate()

        expect(useSyncQueueStore.getState().items).toHaveLength(1)
        expect(
            useWorkspaceStateStore.getState().sessions[wsId]?.notes
        ).toBe('Offline sync test - December 3')

        // Render Dashboard after reload -> Pending Sync must show 01
        renderAppAt(['/'])
        await waitFor(() => {
            const pendingCard = screen
                .getByText('Pending Sync')
                .closest('div')?.parentElement
            expect(pendingCard).toBeTruthy()
            expect(within(pendingCard!).getByText('01')).toBeInTheDocument()
        })

        // Reconnect online -> automatic sync completes, removes queue item, and updates server version to 16
        networkDown = false
        setNavigatorOnline(true)
        await act(async () => {
            window.dispatchEvent(new Event('online'))
        })

        await waitFor(() => {
            expect(useSyncQueueStore.getState().items).toHaveLength(0)
        })

        expect(
            useWorkspaceStateStore.getState().sessions[wsId]
        ).toMatchObject({
            dirty: false,
            baseServerVersion: 16,
            notes: 'Offline sync test - December 3',
        })

        stopListeners()
    })

    it('regression 7: fetchSnapshotsRemote advances clean session baseServerVersion to match latest server snapshot', async () => {
        const wsId = 'efefefef-1111-2222-3333-444444444444'
        useWorkspaceStore.setState({
            workspaces: [
                {
                    id: wsId,
                    name: 'Version Alignment WS',
                    description: 'Test',
                    dashboardId: 'sales-analytics',
                    currentServerVersion: 15,
                    schemaVersion: 1,
                    role: 'OWNER',
                    updatedAt: '2026-12-02T10:00:00',
                    isDemo: false,
                    syncStatus: 'synced',
                },
            ],
        })
        useWorkspaceStateStore.setState({
            sessions: {
                [wsId]: {
                    period: '6',
                    notes: 'Offline reconnect verification',
                    scrollY: 0,
                    lastSaved: '2026-12-02T10:00:00',
                    baseServerVersion: 15,
                    localRevision: 354,
                    dirty: false,
                },
            },
            snapshots: [],
        })

        fetchMock.mockResolvedValueOnce(
            jsonResponse({
                content: [
                    {
                        id: '15151515-1515-1515-1515-151515151515',
                        workspaceId: wsId,
                        serverVersion: 22,
                        schemaVersion: 1,
                        snapshotJson: {
                            period: '6',
                            notes: 'Server v22 notes',
                            scrollY: 0,
                        },
                        reason: 'sync',
                        createdByUserId: mockUser.id,
                        deviceSessionId: mockAuthResponse.sessionId,
                        createdAt: '2026-12-03T11:00:00',
                    },
                ],
                page: 0,
                size: 20,
                totalElements: 1,
                totalPages: 1,
            })
        )

        await useWorkspaceStateStore.getState().fetchSnapshotsRemote(wsId)

        expect(
            useWorkspaceStateStore.getState().sessions[wsId]?.baseServerVersion
        ).toBe(22)
        expect(
            useWorkspaceStore.getState().workspaces[0]?.currentServerVersion
        ).toBe(22)
    })

    it('regression 8: immediate Back to Dashboard click while offline flushes pending notes to SYNC_STATE in IndexedDB and shows Pending Sync 01', async () => {
        const wsId = 'abababab-1111-2222-3333-444444444444'
        useWorkspaceStore.setState({
            workspaces: [
                {
                    id: wsId,
                    name: 'FlowBack Demo Workspace',
                    description: 'sales-analytics · flowback-demo',
                    dashboardId: 'sales-analytics',
                    clientSlug: 'flowback-demo',
                    currentServerVersion: 15,
                    schemaVersion: 1,
                    role: 'OWNER',
                    updatedAt: '2026-12-02T10:00:00',
                    isDemo: false,
                    syncStatus: 'synced',
                },
            ],
        })

        fetchMock.mockRejectedValue(new TypeError('Offline'))
        setNavigatorOnline(false)
        const stopListeners = startAutoSyncListeners()

        renderAppAt([`/workspace/${wsId}`])

        await waitFor(() => {
            expect(
                screen.getByText('FlowBack Demo Workspace')
            ).toBeInTheDocument()
        })

        fireEvent.change(screen.getByLabelText(/analyst notes/i), {
            target: { value: 'Offline immediate back nav test' },
        })

        // Navigate back immediately before the 450ms debounce timer fires
        fireEvent.click(
            screen.getByRole('button', { name: /back to dashboard/i })
        )

        await waitFor(() => {
            expect(screen.getByText('Pending Sync')).toBeInTheDocument()
        })

        expect(useWorkspaceStateStore.getState().sessions[wsId]).toMatchObject({
            notes: 'Offline immediate back nav test',
            dirty: true,
            localRevision: 1,
            baseServerVersion: 15,
        })

        expect(useSyncQueueStore.getState().items).toHaveLength(1)
        expect(useSyncQueueStore.getState().items[0]).toMatchObject({
            type: 'SYNC_STATE',
            workspaceId: wsId,
            status: 'pending',
            localRevision: 1,
            payload: {
                notes: 'Offline immediate back nav test',
            },
        })

        await flushPendingStorageOperations()
        const raw = await indexedDbStorage.getItem(SYNC_QUEUE_STORAGE_KEY)
        expect(typeof raw).toBe('string')
        const parsed = JSON.parse(raw as string) as {
            state: {
                items: Array<{
                    workspaceId: string
                    type: string
                    payload?: { notes?: string }
                }>
            }
        }
        expect(parsed.state.items).toHaveLength(1)
        expect(parsed.state.items[0]).toMatchObject({
            workspaceId: wsId,
            type: 'SYNC_STATE',
            payload: { notes: 'Offline immediate back nav test' },
        })

        const pendingCard = screen
            .getByText('Pending Sync')
            .closest('div')?.parentElement
        expect(pendingCard).toBeTruthy()
        expect(within(pendingCard!).getByText('01')).toBeInTheDocument()

        stopListeners()
    })

    it('regression 9: debounced offline Analyst Notes edit persists in IndexedDB after navigating to Dashboard and keeps Pending Sync 01', async () => {
        const wsId = 'cdcdcdcd-2222-3333-4444-555555555555'
        useWorkspaceStore.setState({
            workspaces: [
                {
                    id: wsId,
                    name: 'FlowBack Demo Workspace',
                    description: 'sales-analytics · flowback-demo',
                    dashboardId: 'sales-analytics',
                    clientSlug: 'flowback-demo',
                    currentServerVersion: 15,
                    schemaVersion: 1,
                    role: 'OWNER',
                    updatedAt: '2026-12-02T10:00:00',
                    isDemo: false,
                    syncStatus: 'synced',
                },
            ],
        })

        fetchMock.mockRejectedValue(new TypeError('Failed to fetch'))
        setNavigatorOnline(false)
        const stopListeners = startAutoSyncListeners()

        renderAppAt([`/workspace/${wsId}`])

        await waitFor(() => {
            expect(
                screen.getByText('FlowBack Demo Workspace')
            ).toBeInTheDocument()
        })

        // 1. Edit Analyst Notes while offline and wait for 450ms debounce to persist SYNC_STATE
        fireEvent.change(screen.getByLabelText(/analyst notes/i), {
            target: { value: 'Offline dashboard persistence check' },
        })

        await waitFor(
            async () => {
                expect(useSyncQueueStore.getState().items).toHaveLength(1)
                const raw = await indexedDbStorage.getItem(
                    SYNC_QUEUE_STORAGE_KEY
                )
                expect(typeof raw).toBe('string')
                const parsed = JSON.parse(raw as string) as {
                    state: { items: Array<{ type: string; workspaceId: string }> }
                }
                expect(parsed.state.items).toHaveLength(1)
                expect(parsed.state.items[0]).toMatchObject({
                    type: 'SYNC_STATE',
                    workspaceId: wsId,
                })
            },
            { timeout: 2000 }
        )

        // 2. Navigate back to Dashboard while still offline
        fireEvent.click(
            screen.getByRole('button', { name: /back to dashboard/i })
        )

        await waitFor(() => {
            expect(screen.getByText('Pending Sync')).toBeInTheDocument()
        })

        // Allow Dashboard mount effects (fetchWorkspaces rejection offline) to settle
        await waitFor(() => {
            expect(useWorkspaceStore.getState().isLoadingRemote).toBe(false)
        })

        // Queue remains persisted with attempts: 0 while offline
        expect(useSyncQueueStore.getState().items).toHaveLength(1)
        expect(useSyncQueueStore.getState().items[0]).toMatchObject({
            type: 'SYNC_STATE',
            workspaceId: wsId,
            status: 'pending',
            attempts: 0,
            payload: { notes: 'Offline dashboard persistence check' },
        })

        const pendingCard = screen
            .getByText('Pending Sync')
            .closest('div')?.parentElement
        expect(pendingCard).toBeTruthy()
        expect(within(pendingCard!).getByText('01')).toBeInTheDocument()

        // Also verify that even if browser navigator.onLine stays true while network fails,
        // Dashboard's mount flushSyncQueue() does not drop the SYNC_STATE item.
        setNavigatorOnline(true)
        await act(async () => {
            useSyncQueueStore.getState().setOnline(true)
            await flushSyncQueue()
        })

        // 3. Queue remains persisted in store and IndexedDB, and Pending Sync displays 01
        expect(useSyncQueueStore.getState().items).toHaveLength(1)
        expect(useSyncQueueStore.getState().items[0]).toMatchObject({
            type: 'SYNC_STATE',
            workspaceId: wsId,
            status: 'pending',
            payload: { notes: 'Offline dashboard persistence check' },
        })
        expect(
            useSyncQueueStore.getState().items[0]?.attempts
        ).toBeGreaterThanOrEqual(1)

        const rawAfterDashboard = await indexedDbStorage.getItem(
            SYNC_QUEUE_STORAGE_KEY
        )
        const parsedAfterDashboard = JSON.parse(
            rawAfterDashboard as string
        ) as {
            state: {
                items: Array<{
                    type: string
                    workspaceId: string
                    status: string
                    payload?: { notes?: string }
                }>
            }
        }
        expect(parsedAfterDashboard.state.items).toHaveLength(1)
        expect(parsedAfterDashboard.state.items[0]).toMatchObject({
            type: 'SYNC_STATE',
            workspaceId: wsId,
            status: 'pending',
            payload: { notes: 'Offline dashboard persistence check' },
        })

        expect(within(pendingCard!).getByText('01')).toBeInTheDocument()

        stopListeners()
    })

    it('regression 10: full StrictMode App lifecycle preserves offline SYNC_STATE across Dashboard navigation and simulated reload', async () => {
        const wsId = 'dddddddd-3333-4444-5555-666666666666'
        const serverWorkspace: WorkspaceResponse = {
            id: wsId,
            name: 'FlowBack Demo Workspace',
            dashboardId: 'sales-analytics',
            clientSlug: 'flowback-demo',
            currentServerVersion: 15,
            schemaVersion: 1,
            role: 'OWNER',
            createdAt: '2026-12-01T10:00:00',
            updatedAt: '2026-12-02T10:00:00',
        }

        let networkDown = false
        fetchMock.mockImplementation(async (input) => {
            if (networkDown) {
                throw new TypeError('Failed to fetch')
            }
            const url = String(input)
            if (url.endsWith('/v1/auth/me')) {
                return jsonResponse(mockUser, 200)
            }
            if (url.includes(`/v1/workspaces/${wsId}/conflicts`)) {
                return jsonResponse({
                    content: [],
                    page: 0,
                    size: 20,
                    totalElements: 0,
                    totalPages: 0,
                })
            }
            if (url.includes(`/v1/workspaces/${wsId}/snapshots`)) {
                return jsonResponse({
                    content: [],
                    page: 0,
                    size: 20,
                    totalElements: 0,
                    totalPages: 0,
                })
            }
            if (url.endsWith(`/v1/workspaces/${wsId}`)) {
                return jsonResponse(serverWorkspace, 200)
            }
            if (url.includes('/v1/workspaces')) {
                return jsonResponse({
                    content: [serverWorkspace],
                    page: 0,
                    size: 12,
                    totalElements: 1,
                    totalPages: 1,
                })
            }
            return jsonResponse({}, 404)
        })

        window.history.pushState({}, '', '/')
        const firstMount = render(
            <StrictMode>
                <App />
            </StrictMode>
        )

        // Open FlowBack Demo Workspace from Dashboard while online
        await waitFor(() => {
            expect(
                screen.getByRole('heading', {
                    name: 'FlowBack Demo Workspace',
                })
            ).toBeInTheDocument()
        })

        fireEvent.click(
            screen.getByRole('heading', { name: 'FlowBack Demo Workspace' })
        )

        await waitFor(() => {
            expect(screen.getByLabelText(/analyst notes/i)).toBeInTheDocument()
        })

        // Switch browser offline (DevTools Offline equivalent)
        networkDown = true
        setNavigatorOnline(false)
        await act(async () => {
            window.dispatchEvent(new Event('offline'))
        })

        // Edit Analyst Notes while offline and wait for 450ms debounce -> SYNC_STATE persisted
        fireEvent.change(screen.getByLabelText(/analyst notes/i), {
            target: { value: 'StrictMode offline navigation test' },
        })

        await waitFor(
            async () => {
                expect(useSyncQueueStore.getState().items).toHaveLength(1)
                const raw = await indexedDbStorage.getItem(
                    SYNC_QUEUE_STORAGE_KEY
                )
                expect(typeof raw).toBe('string')
                const parsed = JSON.parse(raw as string) as {
                    state: { items: Array<{ type: string; workspaceId: string }> }
                }
                expect(parsed.state.items).toHaveLength(1)
                expect(parsed.state.items[0]).toMatchObject({
                    type: 'SYNC_STATE',
                    workspaceId: wsId,
                })
            },
            { timeout: 2000 }
        )

        // Wait past 1200ms scheduleWorkspaceSync window while still offline
        await act(async () => {
            await new Promise((resolve) => setTimeout(resolve, 1300))
        })

        expect(useSyncQueueStore.getState().items).toHaveLength(1)

        // Click Back to Dashboard -> SPA navigation must preserve SYNC_STATE & show Pending Sync: 01
        fireEvent.click(
            screen.getByRole('button', { name: /back to dashboard/i })
        )

        await waitFor(() => {
            expect(screen.getByText('Pending Sync')).toBeInTheDocument()
        })

        await waitFor(() => {
            expect(useWorkspaceStore.getState().isLoadingRemote).toBe(false)
        })

        expect(useSyncQueueStore.getState().items).toHaveLength(1)
        const pendingCardAfterNav = screen
            .getByText('Pending Sync')
            .closest('div')?.parentElement
        expect(pendingCardAfterNav).toBeTruthy()
        expect(within(pendingCardAfterNav!).getByText('01')).toBeInTheDocument()

        // Simulate full browser reload on Dashboard while still offline
        firstMount.unmount()
        useAuthStore.setState({
            hasBootstrapped: false,
            isBootstrapping: true,
        })
        await useWorkspaceStore.persist.rehydrate()
        await useWorkspaceStateStore.persist.rehydrate()
        await useSyncQueueStore.persist.rehydrate()

        window.history.pushState({}, '', '/')
        render(
            <StrictMode>
                <App />
            </StrictMode>
        )

        await waitFor(() => {
            expect(screen.getByText('Pending Sync')).toBeInTheDocument()
        })

        expect(useSyncQueueStore.getState().items).toHaveLength(1)
        const rawAfterReload = await indexedDbStorage.getItem(
            SYNC_QUEUE_STORAGE_KEY
        )
        const parsedAfterReload = JSON.parse(rawAfterReload as string) as {
            state: {
                items: Array<{
                    type: string
                    workspaceId: string
                    payload?: { notes?: string }
                }>
            }
        }
        expect(parsedAfterReload.state.items).toHaveLength(1)
        expect(parsedAfterReload.state.items[0]).toMatchObject({
            type: 'SYNC_STATE',
            workspaceId: wsId,
            payload: { notes: 'StrictMode offline navigation test' },
        })

        const pendingCardAfterReload = screen
            .getByText('Pending Sync')
            .closest('div')?.parentElement
        expect(pendingCardAfterReload).toBeTruthy()
        expect(
            within(pendingCardAfterReload!).getByText('01')
        ).toBeInTheDocument()
    })

    it('regression 11: Keep Server with null serverSnapshotJson resets to empty defaults instead of keeping clientSnapshotJson', async () => {
        const wsId = '12121212-1212-1212-1212-121212121212'
        const conflictId = '23232323-2323-2323-2323-232323232323'

        const emptyServerWorkspace: WorkspaceResponse = {
            id: wsId,
            name: 'Keep Server Null Snapshot',
            dashboardId: 'sales-analytics',
            clientSlug: 'keep-server-null',
            currentServerVersion: 0,
            schemaVersion: 1,
            role: 'OWNER',
            createdAt: '2026-12-01T10:00:00',
            updatedAt: '2026-12-02T10:00:00',
        }

        const openConflict: ConflictResponse = {
            id: conflictId,
            workspaceId: wsId,
            syncOperationId: '34343434-3434-3434-3434-343434343434',
            baseServerVersion: 1,
            serverVersion: 0,
            serverSnapshotId: null,
            serverSnapshotJson: null,
            clientSnapshotJson: {
                period: '12',
                notes: 'Client only notes that must not win',
                scrollY: 120,
            },
            status: 'OPEN',
            resolutionStrategy: null,
            resolvedSnapshotId: null,
            resolvedByUserId: null,
            createdAt: '2026-12-02T10:00:00',
            resolvedAt: null,
        }

        fetchMock.mockImplementation(async (input, init) => {
            const url = String(input)
            if (url.endsWith(`/v1/workspaces/${wsId}/conflicts/${conflictId}/resolve`)) {
                const body = JSON.parse(String(init?.body)) as { strategy: string }
                expect(body.strategy).toBe('KEEP_SERVER')
                return jsonResponse({
                    ...openConflict,
                    status: 'RESOLVED',
                    resolutionStrategy: 'KEEP_SERVER',
                    resolvedSnapshotId: null,
                    resolvedByUserId: mockUser.id,
                    resolvedAt: '2026-12-02T10:05:00',
                })
            }
            if (url.includes(`/v1/workspaces/${wsId}/conflicts`)) {
                return jsonResponse({
                    content: [openConflict],
                    page: 0,
                    size: 20,
                    totalElements: 1,
                    totalPages: 1,
                })
            }
            if (url.endsWith(`/v1/workspaces/${wsId}/snapshots/latest`)) {
                return jsonResponse({ message: 'No snapshots' }, 404)
            }
            if (url.includes(`/v1/workspaces/${wsId}/snapshots`)) {
                return jsonResponse({
                    content: [],
                    page: 0,
                    size: 20,
                    totalElements: 0,
                    totalPages: 0,
                })
            }
            if (url.includes(`/v1/workspaces/${wsId}/recovery-events`)) {
                return jsonResponse({
                    content: [],
                    page: 0,
                    size: 10,
                    totalElements: 0,
                    totalPages: 0,
                })
            }
            if (url.endsWith(`/v1/workspaces/${wsId}`)) {
                return jsonResponse(emptyServerWorkspace)
            }
            return jsonResponse({}, 404)
        })

        useWorkspaceStore.setState({
            workspaces: [
                {
                    id: wsId,
                    name: emptyServerWorkspace.name,
                    description: 'Test',
                    dashboardId: emptyServerWorkspace.dashboardId,
                    currentServerVersion: 0,
                    schemaVersion: 1,
                    role: 'OWNER',
                    updatedAt: emptyServerWorkspace.updatedAt,
                    isDemo: false,
                    syncStatus: 'synced',
                },
            ],
        })
        useWorkspaceStateStore.setState({
            sessions: {
                [wsId]: {
                    period: '12',
                    notes: 'Client only notes that must not win',
                    scrollY: 120,
                    lastSaved: '2026-12-02T10:00:00',
                    baseServerVersion: 1,
                    localRevision: 2,
                    dirty: true,
                },
            },
            snapshots: [],
        })
        useSyncQueueStore.getState().setConflicts(wsId, [openConflict])

        renderAppAt([`/workspace/${wsId}`])

        await waitFor(() => {
            expect(
                screen.getByRole('button', { name: /keep server/i })
            ).toBeInTheDocument()
        })

        fireEvent.click(screen.getByRole('button', { name: /keep server/i }))

        await waitFor(() => {
            expect(
                screen.queryByText(/sync conflict detected/i)
            ).not.toBeInTheDocument()
        })

        const notesArea = screen.getByLabelText(
            /analyst notes/i
        ) as HTMLTextAreaElement
        expect(notesArea.value).toBe('')
        expect(useWorkspaceStateStore.getState().sessions[wsId]).toMatchObject({
            notes: '',
            period: '6',
            scrollY: 0,
            baseServerVersion: 0,
            dirty: false,
        })
        expect(useSyncQueueStore.getState().items).toHaveLength(0)
    })

    it('regression 12: Keep Server reconciles 409 already-resolved conflict, clears banner, unwedges SYNC_STATE, and syncs to latest server state', async () => {
        const wsId = '45454545-4545-4545-4545-454545454545'
        const conflictId = '56565656-5656-5656-5656-565656565656'
        const latestSnapshotId = '67676767-6767-6767-6767-676767676767'

        const staleConflict: ConflictResponse = {
            id: conflictId,
            workspaceId: wsId,
            syncOperationId: '78787878-7878-7878-7878-787878787878',
            baseServerVersion: 34,
            serverVersion: 35,
            serverSnapshotId: '89898989-8989-8989-8989-898989898989',
            serverSnapshotJson: { period: '6', notes: '', scrollY: 0 },
            clientSnapshotJson: {
                period: '6',
                notes: 'Conflict Test - Local Version',
                scrollY: 0,
            },
            status: 'OPEN',
            resolutionStrategy: null,
            resolvedSnapshotId: null,
            resolvedByUserId: null,
            createdAt: '2026-12-05T06:05:53',
            resolvedAt: null,
        }

        const latestSnapshot: WorkspaceSnapshotResponse = {
            id: latestSnapshotId,
            workspaceId: wsId,
            serverVersion: 41,
            schemaVersion: 1,
            snapshotJson: {
                period: '6',
                notes: 'Authoritative Server v41',
                scrollY: 0,
            },
            reason: 'sync',
            createdByUserId: mockUser.id,
            deviceSessionId: mockAuthResponse.sessionId,
            createdAt: '2026-12-05T06:11:10',
        }

        const remoteWorkspace: WorkspaceResponse = {
            id: wsId,
            name: 'Already Resolved WS',
            dashboardId: 'sales-analytics',
            clientSlug: 'already-resolved',
            currentServerVersion: 41,
            schemaVersion: 1,
            role: 'OWNER',
            createdAt: '2026-12-05T06:00:00',
            updatedAt: '2026-12-05T06:11:10',
        }

        let conflictsFetchCount = 0
        fetchMock.mockImplementation(async (input) => {
            const url = String(input)
            if (url.endsWith(`/v1/workspaces/${wsId}/conflicts/${conflictId}/resolve`)) {
                return jsonResponse(
                    {
                        status: 409,
                        error: 'Conflict',
                        message: 'Conflict has already been resolved',
                    },
                    409
                )
            }
            if (url.endsWith(`/v1/workspaces/${wsId}/conflicts/${conflictId}`)) {
                return jsonResponse({
                    ...staleConflict,
                    status: 'RESOLVED',
                    resolutionStrategy: 'KEEP_CLIENT',
                    resolvedSnapshotId: latestSnapshotId,
                    resolvedByUserId: mockUser.id,
                    resolvedAt: '2026-12-05T06:07:06',
                })
            }
            if (url.includes(`/v1/workspaces/${wsId}/conflicts`)) {
                conflictsFetchCount += 1
                // Initial mount saw OPEN; re-fetch after 409 sees empty OPEN list
                return jsonResponse({
                    content: conflictsFetchCount === 1 ? [staleConflict] : [],
                    page: 0,
                    size: 20,
                    totalElements: conflictsFetchCount === 1 ? 1 : 0,
                    totalPages: conflictsFetchCount === 1 ? 1 : 0,
                })
            }
            if (url.endsWith(`/v1/workspaces/${wsId}/snapshots/latest`)) {
                return jsonResponse(latestSnapshot)
            }
            if (url.includes(`/v1/workspaces/${wsId}/snapshots`)) {
                return jsonResponse({
                    content: [latestSnapshot],
                    page: 0,
                    size: 20,
                    totalElements: 1,
                    totalPages: 1,
                })
            }
            if (url.includes(`/v1/workspaces/${wsId}/recovery-events`)) {
                return jsonResponse({
                    content: [],
                    page: 0,
                    size: 10,
                    totalElements: 0,
                    totalPages: 0,
                })
            }
            if (url.endsWith(`/v1/workspaces/${wsId}`)) {
                return jsonResponse(remoteWorkspace)
            }
            return jsonResponse({}, 404)
        })

        useWorkspaceStore.setState({
            workspaces: [
                {
                    id: wsId,
                    name: remoteWorkspace.name,
                    description: 'Test',
                    dashboardId: remoteWorkspace.dashboardId,
                    currentServerVersion: 35,
                    schemaVersion: 1,
                    role: 'OWNER',
                    updatedAt: '2026-12-05T06:05:53',
                    isDemo: false,
                    syncStatus: 'synced',
                },
            ],
        })
        useWorkspaceStateStore.setState({
            sessions: {
                [wsId]: {
                    period: '6',
                    notes: 'Conflict Test - Local Version',
                    scrollY: 0,
                    lastSaved: '2026-12-05T06:05:53',
                    baseServerVersion: 34,
                    localRevision: 100,
                    dirty: true,
                },
            },
            snapshots: [],
        })
        useSyncQueueStore.getState().setConflicts(wsId, [staleConflict])
        useSyncQueueStore.getState().enqueueStateSync(wsId, {
            baseServerVersion: 34,
            localRevision: 100,
            schemaVersion: 1,
            payload: {
                period: '6',
                notes: 'Conflict Test - Local Version',
                scrollY: 0,
            },
        })
        useSyncQueueStore
            .getState()
            .markItemStatus(`state-${wsId}`, 'conflict', 'Stale conflict')

        renderAppAt([`/workspace/${wsId}`])

        await waitFor(() => {
            expect(
                screen.getByRole('button', { name: /keep server/i })
            ).toBeInTheDocument()
        })

        fireEvent.click(screen.getByRole('button', { name: /keep server/i }))

        await waitFor(() => {
            expect(
                screen.queryByText(/sync conflict detected/i)
            ).not.toBeInTheDocument()
        })

        expect(
            screen.getByText(
                /already resolved on the server\. workspace synced to the latest server state\./i
            )
        ).toBeInTheDocument()
        expect(
            (screen.getByLabelText(/analyst notes/i) as HTMLTextAreaElement)
                .value
        ).toBe('Authoritative Server v41')
        expect(useWorkspaceStateStore.getState().sessions[wsId]).toMatchObject({
            notes: 'Authoritative Server v41',
            baseServerVersion: 41,
            dirty: false,
        })
        expect(
            useSyncQueueStore.getState().conflictsByWorkspace[wsId] ?? []
        ).toHaveLength(0)
        expect(
            useSyncQueueStore
                .getState()
                .items.filter((item) => item.workspaceId === wsId)
        ).toHaveLength(0)
    })

    it('regression 13: setConflicts with empty OPEN list unwedges stuck SYNC_STATE conflict item so subsequent edits sync cleanly', async () => {
        const wsId = '90909090-9090-9090-9090-909090909090'
        const conflictId = '91919191-9191-9191-9191-919191919191'

        useWorkspaceStore.setState({
            workspaces: [
                {
                    id: wsId,
                    name: 'Unwedge Queue WS',
                    description: 'Test',
                    dashboardId: 'sales-analytics',
                    currentServerVersion: 5,
                    schemaVersion: 1,
                    role: 'OWNER',
                    updatedAt: '2026-12-05T06:00:00',
                    isDemo: false,
                    syncStatus: 'synced',
                },
            ],
        })

        const staleConflict: ConflictResponse = {
            id: conflictId,
            workspaceId: wsId,
            syncOperationId: '92929292-9292-9292-9292-929292929292',
            baseServerVersion: 4,
            serverVersion: 5,
            serverSnapshotId: null,
            serverSnapshotJson: { period: '6', notes: 'Server', scrollY: 0 },
            clientSnapshotJson: { period: '6', notes: 'Local', scrollY: 0 },
            status: 'OPEN',
            resolutionStrategy: null,
            resolvedSnapshotId: null,
            resolvedByUserId: null,
            createdAt: '2026-12-05T06:00:00',
            resolvedAt: null,
        }

        const queue = useSyncQueueStore.getState()
        queue.setConflicts(wsId, [staleConflict])
        queue.enqueueStateSync(wsId, {
            baseServerVersion: 4,
            localRevision: 10,
            schemaVersion: 1,
            payload: { period: '6', notes: 'Local', scrollY: 0 },
        })
        queue.markItemStatus(`state-${wsId}`, 'conflict', 'Stuck conflict')

        // Server reports zero OPEN conflicts
        queue.setConflicts(wsId, [])

        expect(
            useSyncQueueStore
                .getState()
                .items.filter((item) => item.workspaceId === wsId)
        ).toHaveLength(0)

        // Subsequent edit enqueues as pending (not stuck as conflict) and flushes
        fetchMock.mockImplementation(async (input, init) => {
            const url = String(input)
            if (url.endsWith(`/v1/workspaces/${wsId}/sync`)) {
                const body = JSON.parse(String(init?.body)) as {
                    idempotencyKey: string
                    baseServerVersion: number
                    localRevision: number
                    schemaVersion: number
                    snapshotJson: { notes?: string; period?: string; scrollY?: number }
                }
                const snap: WorkspaceSnapshotResponse = {
                    id: '93939393-9393-9393-9393-939393939393',
                    workspaceId: wsId,
                    serverVersion: 6,
                    schemaVersion: body.schemaVersion,
                    snapshotJson: body.snapshotJson,
                    reason: 'sync',
                    createdByUserId: mockUser.id,
                    deviceSessionId: mockAuthResponse.sessionId,
                    createdAt: '2026-12-05T06:01:00',
                }
                return jsonResponse({
                    syncOperationId: '94949494-9494-9494-9494-949494949494',
                    workspaceId: wsId,
                    idempotencyKey: body.idempotencyKey,
                    outcome: 'SUCCESS',
                    responseStatus: 200,
                    baseServerVersion: body.baseServerVersion,
                    localRevision: body.localRevision,
                    resultingServerVersion: 6,
                    schemaVersion: body.schemaVersion,
                    snapshotId: snap.id,
                    snapshot: snap,
                    conflict: null,
                    createdAt: '2026-12-05T06:01:00',
                })
            }
            return jsonResponse({}, 404)
        })

        useSyncQueueStore.getState().enqueueStateSync(wsId, {
            baseServerVersion: 5,
            localRevision: 11,
            schemaVersion: 1,
            payload: { period: '6', notes: 'Fresh edit after unwedge', scrollY: 0 },
        })
        expect(useSyncQueueStore.getState().items[0]?.status).toBe('pending')

        await flushSyncQueue(wsId)

        expect(useSyncQueueStore.getState().items).toHaveLength(0)
        expect(fetchMock).toHaveBeenCalledTimes(1)
    })

    it('regression 14: protects editor during open conflict, clears pending timers before resolving, and refreshes snapshot history after resolution', async () => {
        const wsId = '95959595-9595-9595-9595-959595959595'
        const conflictId = '96969696-9696-9696-9696-969696969696'
        const resolvedSnapId = '97979797-9797-9797-9797-979797979797'

        const openConflict: ConflictResponse = {
            id: conflictId,
            workspaceId: wsId,
            syncOperationId: '98989898-9898-9898-9898-989898989898',
            baseServerVersion: 4,
            serverVersion: 5,
            serverSnapshotId: '99999999-0000-0000-0000-000000000001',
            serverSnapshotJson: {
                period: '6',
                notes: 'Server v5 notes',
                scrollY: 0,
            },
            clientSnapshotJson: {
                period: '6',
                notes: 'Local v4 notes',
                scrollY: 0,
            },
            status: 'OPEN',
            resolutionStrategy: null,
            resolvedSnapshotId: null,
            resolvedByUserId: null,
            createdAt: '2026-12-05T07:00:00',
            resolvedAt: null,
        }

        const mergedSnapshot: WorkspaceSnapshotResponse = {
            id: resolvedSnapId,
            workspaceId: wsId,
            serverVersion: 6,
            schemaVersion: 1,
            snapshotJson: {
                period: '6',
                notes: 'Server v5 notes\n---\nLocal v4 notes',
                scrollY: 0,
            },
            reason: 'conflict_merge',
            createdByUserId: mockUser.id,
            deviceSessionId: mockAuthResponse.sessionId,
            createdAt: '2026-12-05T07:05:00',
        }

        let snapshotsListCalls = 0
        let resolvedYet = false
        fetchMock.mockImplementation(async (input) => {
            const url = String(input)
            if (url.endsWith(`/v1/workspaces/${wsId}/conflicts/${conflictId}/resolve`)) {
                resolvedYet = true
                return jsonResponse({
                    ...openConflict,
                    status: 'RESOLVED',
                    resolutionStrategy: 'MERGE',
                    resolvedSnapshotId: resolvedSnapId,
                    resolvedByUserId: mockUser.id,
                    resolvedAt: '2026-12-05T07:05:00',
                })
            }
            if (url.includes(`/v1/workspaces/${wsId}/conflicts`)) {
                return jsonResponse({
                    content: resolvedYet ? [] : [openConflict],
                    page: 0,
                    size: 20,
                    totalElements: resolvedYet ? 0 : 1,
                    totalPages: resolvedYet ? 0 : 1,
                })
            }
            if (url.endsWith(`/v1/workspaces/${wsId}/snapshots/${resolvedSnapId}`)) {
                return jsonResponse(mergedSnapshot)
            }
            if (url.includes(`/v1/workspaces/${wsId}/snapshots`)) {
                snapshotsListCalls += 1
                return jsonResponse({
                    content: resolvedYet ? [mergedSnapshot] : [],
                    page: 0,
                    size: 20,
                    totalElements: resolvedYet ? 1 : 0,
                    totalPages: resolvedYet ? 1 : 0,
                })
            }
            if (url.includes(`/v1/workspaces/${wsId}/recovery-events`)) {
                return jsonResponse({
                    content: [],
                    page: 0,
                    size: 10,
                    totalElements: 0,
                    totalPages: 0,
                })
            }
            if (url.endsWith(`/v1/workspaces/${wsId}`)) {
                return jsonResponse({
                    id: wsId,
                    name: 'Protected Editor WS',
                    dashboardId: 'sales-analytics',
                    clientSlug: 'protected-editor',
                    currentServerVersion: resolvedYet ? 6 : 5,
                    schemaVersion: 1,
                    role: 'OWNER',
                    createdAt: '2026-12-05T06:00:00',
                    updatedAt: '2026-12-05T07:05:00',
                })
            }
            return jsonResponse({}, 404)
        })

        useWorkspaceStore.setState({
            workspaces: [
                {
                    id: wsId,
                    name: 'Protected Editor WS',
                    description: 'Test',
                    dashboardId: 'sales-analytics',
                    currentServerVersion: 5,
                    schemaVersion: 1,
                    role: 'OWNER',
                    updatedAt: '2026-12-05T07:00:00',
                    isDemo: false,
                    syncStatus: 'synced',
                },
            ],
        })
        useWorkspaceStateStore.setState({
            sessions: {
                [wsId]: {
                    period: '6',
                    notes: 'Local v4 notes',
                    scrollY: 0,
                    lastSaved: '2026-12-05T07:00:00',
                    baseServerVersion: 4,
                    localRevision: 2,
                    dirty: true,
                },
            },
            snapshots: [
                {
                    id: '99999999-0000-0000-0000-000000000001',
                    workspaceId: wsId,
                    period: '6',
                    notes: 'Server v5 notes',
                    scrollY: 0,
                    createdAt: '2026-12-05T07:00:00',
                    serverVersion: 5,
                    reason: 'manual',
                    syncStatus: 'synced',
                },
            ],
        })
        useSyncQueueStore.getState().setConflicts(wsId, [openConflict])

        renderAppAt([`/workspace/${wsId}`])

        await waitFor(() => {
            expect(
                screen.getByRole('button', { name: /merge & save/i })
            ).toBeInTheDocument()
        })

        const notesArea = screen.getByLabelText(
            /analyst notes/i
        ) as HTMLTextAreaElement
        const periodSelect = screen.getByLabelText(
            /analytics period/i
        ) as HTMLSelectElement
        const saveButtons = screen.getAllByRole('button', {
            name: /save snapshot/i,
        })
        const restoreButton = screen.getByRole('button', { name: /^restore$/i })

        expect(notesArea).toHaveAttribute('readonly')
        expect(periodSelect).toBeDisabled()
        saveButtons.forEach((btn) => expect(btn).toBeDisabled())
        expect(restoreButton).toBeDisabled()

        const snapshotCallsBeforeResolve = snapshotsListCalls

        fireEvent.click(screen.getByRole('button', { name: /merge & save/i }))

        await waitFor(() => {
            expect(
                screen.queryByText(/sync conflict detected/i)
            ).not.toBeInTheDocument()
        })

        expect(snapshotsListCalls).toBeGreaterThan(snapshotCallsBeforeResolve)
        expect(notesArea).not.toHaveAttribute('readonly')
        expect(periodSelect).not.toBeDisabled()
        expect(notesArea.value).toBe('Server v5 notes\n---\nLocal v4 notes')
    })

    it('regression 15: refreshes open conflicts on tab focus and reconciles workspace when resolved on another session', async () => {
        const wsId = 'abababab-abab-abab-abab-abababababab'
        const conflictId = 'cdcdcdcd-cdcd-cdcd-cdcd-cdcdcdcdcdcd'
        const remoteResolvedSnapId = 'efefefef-efef-efef-efef-efefefefefef'

        const openConflict: ConflictResponse = {
            id: conflictId,
            workspaceId: wsId,
            syncOperationId: '11112222-3333-4444-5555-666677778888',
            baseServerVersion: 4,
            serverVersion: 5,
            serverSnapshotId: '11112222-3333-4444-5555-666677779999',
            serverSnapshotJson: {
                period: '6',
                notes: 'Server v5',
                scrollY: 0,
            },
            clientSnapshotJson: {
                period: '6',
                notes: 'Stale local notes',
                scrollY: 0,
            },
            status: 'OPEN',
            resolutionStrategy: null,
            resolvedSnapshotId: null,
            resolvedByUserId: null,
            createdAt: '2026-12-05T07:10:00',
            resolvedAt: null,
        }

        const remoteResolvedSnap: WorkspaceSnapshotResponse = {
            id: remoteResolvedSnapId,
            workspaceId: wsId,
            serverVersion: 6,
            schemaVersion: 1,
            snapshotJson: {
                period: '6',
                notes: 'Resolved on Tab A v6',
                scrollY: 0,
            },
            reason: 'conflict_keep_client',
            createdByUserId: mockUser.id,
            deviceSessionId: 'other-session',
            createdAt: '2026-12-05T07:12:00',
        }

        let resolvedOnServer = false
        fetchMock.mockImplementation(async (input) => {
            const url = String(input)
            if (url.includes(`/v1/workspaces/${wsId}/conflicts`)) {
                return jsonResponse({
                    content: resolvedOnServer ? [] : [openConflict],
                    page: 0,
                    size: 20,
                    totalElements: resolvedOnServer ? 0 : 1,
                    totalPages: resolvedOnServer ? 0 : 1,
                })
            }
            if (url.endsWith(`/v1/workspaces/${wsId}/snapshots/latest`)) {
                return jsonResponse(remoteResolvedSnap)
            }
            if (url.includes(`/v1/workspaces/${wsId}/snapshots`)) {
                return jsonResponse({
                    content: resolvedOnServer ? [remoteResolvedSnap] : [],
                    page: 0,
                    size: 20,
                    totalElements: resolvedOnServer ? 1 : 0,
                    totalPages: resolvedOnServer ? 1 : 0,
                })
            }
            if (url.includes(`/v1/workspaces/${wsId}/recovery-events`)) {
                return jsonResponse({
                    content: [],
                    page: 0,
                    size: 10,
                    totalElements: 0,
                    totalPages: 0,
                })
            }
            if (url.endsWith(`/v1/workspaces/${wsId}`)) {
                return jsonResponse({
                    id: wsId,
                    name: 'Focus Refresh WS',
                    dashboardId: 'sales-analytics',
                    clientSlug: 'focus-refresh',
                    currentServerVersion: resolvedOnServer ? 6 : 5,
                    schemaVersion: 1,
                    role: 'OWNER',
                    createdAt: '2026-12-05T07:00:00',
                    updatedAt: '2026-12-05T07:12:00',
                })
            }
            return jsonResponse({}, 404)
        })

        useWorkspaceStore.setState({
            workspaces: [
                {
                    id: wsId,
                    name: 'Focus Refresh WS',
                    description: 'Test',
                    dashboardId: 'sales-analytics',
                    currentServerVersion: 5,
                    schemaVersion: 1,
                    role: 'OWNER',
                    updatedAt: '2026-12-05T07:10:00',
                    isDemo: false,
                    syncStatus: 'synced',
                },
            ],
        })
        useWorkspaceStateStore.setState({
            sessions: {
                [wsId]: {
                    period: '6',
                    notes: 'Stale local notes',
                    scrollY: 0,
                    lastSaved: '2026-12-05T07:10:00',
                    baseServerVersion: 4,
                    localRevision: 2,
                    dirty: true,
                },
            },
            snapshots: [],
        })
        useSyncQueueStore.getState().setConflicts(wsId, [openConflict])
        useSyncQueueStore.getState().enqueueStateSync(wsId, {
            baseServerVersion: 4,
            localRevision: 2,
            schemaVersion: 1,
            payload: {
                period: '6',
                notes: 'Stale local notes',
                scrollY: 0,
            },
        })
        useSyncQueueStore
            .getState()
            .markItemStatus(`state-${wsId}`, 'conflict', 'Open conflict')

        renderAppAt([`/workspace/${wsId}`])

        await waitFor(() => {
            expect(
                screen.getByText(/sync conflict detected \(server v5 vs base v4\)/i)
            ).toBeInTheDocument()
        })

        // Another tab resolves the conflict on the server, then user returns focus to this tab
        resolvedOnServer = true
        act(() => {
            window.dispatchEvent(new Event('focus'))
        })

        await waitFor(() => {
            expect(
                screen.queryByText(/sync conflict detected \(server v5 vs base v4\)/i)
            ).not.toBeInTheDocument()
        })

        expect(
            (screen.getByLabelText(/analyst notes/i) as HTMLTextAreaElement)
                .value
        ).toBe('Resolved on Tab A v6')
        expect(
            useSyncQueueStore
                .getState()
                .items.filter((item) => item.workspaceId === wsId)
        ).toHaveLength(0)
        expect(useWorkspaceStateStore.getState().sessions[wsId]).toMatchObject({
            notes: 'Resolved on Tab A v6',
            baseServerVersion: 6,
            dirty: false,
        })
    })

    it('regression 16: Keep Server (including empty server notes) and Keep Local update workspace state, snapshots, recovery events, and allow subsequent edits to sync', async () => {
        const wsId = 'c1c1c1c1-c1c1-c1c1-c1c1-c1c1c1c1c1c1'
        const conflictServerId = 'c2c2c2c2-c2c2-c2c2-c2c2-c2c2c2c2c2c2'
        const conflictClientId = 'c3c3c3c3-c3c3-c3c3-c3c3-c3c3c3c3c3c3'
        const serverSnapV5Id = 'c4c4c4c4-c4c4-c4c4-c4c4-c4c4c4c4c4c4'
        const clientSnapV7Id = 'c5c5c5c5-c5c5-c5c5-c5c5-c5c5c5c5c5c5'

        const serverSnapV5: WorkspaceSnapshotResponse = {
            id: serverSnapV5Id,
            workspaceId: wsId,
            serverVersion: 5,
            schemaVersion: 1,
            snapshotJson: { period: '6', notes: '', scrollY: 0 },
            reason: 'sync',
            createdByUserId: mockUser.id,
            deviceSessionId: 'other-device',
            createdAt: '2026-12-05T08:00:00',
        }

        const openConflictKeepServer: ConflictResponse = {
            id: conflictServerId,
            workspaceId: wsId,
            syncOperationId: 'c6c6c6c6-c6c6-c6c6-c6c6-c6c6c6c6c6c6',
            baseServerVersion: 4,
            serverVersion: 5,
            serverSnapshotId: serverSnapV5Id,
            serverSnapshotJson: { period: '6', notes: '', scrollY: 0 },
            clientSnapshotJson: {
                period: '6',
                notes: 'Local draft to discard',
                scrollY: 0,
            },
            status: 'OPEN',
            resolutionStrategy: null,
            resolvedSnapshotId: null,
            resolvedByUserId: null,
            createdAt: '2026-12-05T08:01:00',
            resolvedAt: null,
        }

        const openConflictKeepClient: ConflictResponse = {
            id: conflictClientId,
            workspaceId: wsId,
            syncOperationId: 'c7c7c7c7-c7c7-c7c7-c7c7-c7c7c7c7c7c7',
            baseServerVersion: 5,
            serverVersion: 6,
            serverSnapshotId: 'c8c8c8c8-c8c8-c8c8-c8c8-c8c8c8c8c8c8',
            serverSnapshotJson: {
                period: '6',
                notes: 'Remote edit v6',
                scrollY: 0,
            },
            clientSnapshotJson: {
                period: '6',
                notes: 'Post-KeepServer local edit',
                scrollY: 0,
            },
            status: 'OPEN',
            resolutionStrategy: null,
            resolvedSnapshotId: null,
            resolvedByUserId: null,
            createdAt: '2026-12-05T08:03:00',
            resolvedAt: null,
        }

        const resolvedClientSnapV7: WorkspaceSnapshotResponse = {
            id: clientSnapV7Id,
            workspaceId: wsId,
            serverVersion: 7,
            schemaVersion: 1,
            snapshotJson: {
                period: '6',
                notes: 'Post-KeepServer local edit',
                scrollY: 0,
            },
            reason: 'conflict_keep_client',
            createdByUserId: mockUser.id,
            deviceSessionId: mockAuthResponse.sessionId,
            createdAt: '2026-12-05T08:04:00',
        }

        let currentConflict: ConflictResponse | null = openConflictKeepServer
        let snapshotsOnServer: WorkspaceSnapshotResponse[] = [serverSnapV5]
        let serverVersion = 5
        let eventsOnServer: Array<{
            id: string
            workspaceId: string
            actorUserId: string
            deviceSessionId: string | null
            eventType: string
            sourceSnapshotId: string | null
            targetSnapshotId: string | null
            detailsJson: Record<string, unknown>
            createdAt: string
        }> = []

        fetchMock.mockImplementation(async (input, init) => {
            const url = String(input)
            if (
                url.endsWith(
                    `/v1/workspaces/${wsId}/conflicts/${conflictServerId}/resolve`
                )
            ) {
                const body = JSON.parse(String(init?.body)) as {
                    strategy: string
                }
                expect(body.strategy).toBe('KEEP_SERVER')
                currentConflict = null
                eventsOnServer = [
                    {
                        id: 'evt-keep-server',
                        workspaceId: wsId,
                        actorUserId: mockUser.id,
                        deviceSessionId: mockAuthResponse.sessionId,
                        eventType: 'CONFLICT_RESOLVED',
                        sourceSnapshotId: serverSnapV5Id,
                        targetSnapshotId: serverSnapV5Id,
                        detailsJson: {
                            strategy: 'KEEP_SERVER',
                            previousServerVersion: 5,
                            resolvedServerVersion: 5,
                        },
                        createdAt: '2026-12-05T08:02:00',
                    },
                ]
                return jsonResponse({
                    ...openConflictKeepServer,
                    status: 'RESOLVED',
                    resolutionStrategy: 'KEEP_SERVER',
                    resolvedSnapshotId: serverSnapV5Id,
                    resolvedByUserId: mockUser.id,
                    resolvedAt: '2026-12-05T08:02:00',
                })
            }
            if (
                url.endsWith(
                    `/v1/workspaces/${wsId}/conflicts/${conflictClientId}/resolve`
                )
            ) {
                const body = JSON.parse(String(init?.body)) as {
                    strategy: string
                }
                expect(body.strategy).toBe('KEEP_CLIENT')
                currentConflict = null
                serverVersion = 7
                snapshotsOnServer = [resolvedClientSnapV7, serverSnapV5]
                eventsOnServer = [
                    {
                        id: 'evt-keep-client',
                        workspaceId: wsId,
                        actorUserId: mockUser.id,
                        deviceSessionId: mockAuthResponse.sessionId,
                        eventType: 'CONFLICT_RESOLVED',
                        sourceSnapshotId:
                            openConflictKeepClient.serverSnapshotId,
                        targetSnapshotId: clientSnapV7Id,
                        detailsJson: {
                            strategy: 'KEEP_CLIENT',
                            previousServerVersion: 6,
                            resolvedServerVersion: 7,
                        },
                        createdAt: '2026-12-05T08:04:00',
                    },
                    ...eventsOnServer,
                ]
                return jsonResponse({
                    ...openConflictKeepClient,
                    status: 'RESOLVED',
                    resolutionStrategy: 'KEEP_CLIENT',
                    resolvedSnapshotId: clientSnapV7Id,
                    resolvedByUserId: mockUser.id,
                    resolvedAt: '2026-12-05T08:04:00',
                })
            }
            if (url.endsWith(`/v1/workspaces/${wsId}/sync`)) {
                const body = JSON.parse(String(init?.body)) as {
                    idempotencyKey: string
                    baseServerVersion: number
                    localRevision: number
                    schemaVersion: number
                }
                expect(body.baseServerVersion).toBe(5)
                currentConflict = openConflictKeepClient
                serverVersion = 6
                return jsonResponse(
                    {
                        syncOperationId:
                            openConflictKeepClient.syncOperationId!,
                        workspaceId: wsId,
                        idempotencyKey: body.idempotencyKey,
                        outcome: 'CONFLICT',
                        responseStatus: 409,
                        baseServerVersion: 5,
                        localRevision: body.localRevision,
                        resultingServerVersion: 6,
                        schemaVersion: body.schemaVersion,
                        snapshotId: openConflictKeepClient.serverSnapshotId,
                        snapshot: null,
                        conflict: openConflictKeepClient,
                        createdAt: '2026-12-05T08:03:00',
                    },
                    409
                )
            }
            if (
                url.endsWith(`/v1/workspaces/${wsId}/snapshots/${serverSnapV5Id}`)
            ) {
                return jsonResponse(serverSnapV5)
            }
            if (
                url.endsWith(`/v1/workspaces/${wsId}/snapshots/${clientSnapV7Id}`)
            ) {
                return jsonResponse(resolvedClientSnapV7)
            }
            if (url.includes(`/v1/workspaces/${wsId}/conflicts`)) {
                return jsonResponse({
                    content: currentConflict ? [currentConflict] : [],
                    page: 0,
                    size: 20,
                    totalElements: currentConflict ? 1 : 0,
                    totalPages: currentConflict ? 1 : 0,
                })
            }
            if (url.includes(`/v1/workspaces/${wsId}/snapshots`)) {
                return jsonResponse({
                    content: snapshotsOnServer,
                    page: 0,
                    size: 20,
                    totalElements: snapshotsOnServer.length,
                    totalPages: 1,
                })
            }
            if (url.includes(`/v1/workspaces/${wsId}/recovery-events`)) {
                return jsonResponse({
                    content: eventsOnServer,
                    page: 0,
                    size: 10,
                    totalElements: eventsOnServer.length,
                    totalPages: eventsOnServer.length > 0 ? 1 : 0,
                })
            }
            if (url.endsWith(`/v1/workspaces/${wsId}`)) {
                return jsonResponse({
                    id: wsId,
                    name: 'Keep Server & Client WS',
                    dashboardId: 'sales-analytics',
                    clientSlug: 'keep-both',
                    currentServerVersion: serverVersion,
                    schemaVersion: 1,
                    role: 'OWNER',
                    createdAt: '2026-12-05T07:00:00',
                    updatedAt: '2026-12-05T08:04:00',
                })
            }
            return jsonResponse({}, 404)
        })

        useWorkspaceStore.setState({
            workspaces: [
                {
                    id: wsId,
                    name: 'Keep Server & Client WS',
                    description: 'Test',
                    dashboardId: 'sales-analytics',
                    currentServerVersion: 5,
                    schemaVersion: 1,
                    role: 'OWNER',
                    updatedAt: '2026-12-05T08:00:00',
                    isDemo: false,
                    syncStatus: 'synced',
                },
            ],
        })
        useWorkspaceStateStore.setState({
            sessions: {
                [wsId]: {
                    period: '6',
                    notes: 'Local draft to discard',
                    scrollY: 0,
                    lastSaved: '2026-12-05T08:01:00',
                    baseServerVersion: 4,
                    localRevision: 2,
                    dirty: true,
                },
            },
            snapshots: [],
        })
        useSyncQueueStore.getState().setConflicts(wsId, [openConflictKeepServer])

        renderAppAt([`/workspace/${wsId}`])

        // 1. Resolve first conflict via Keep Server (empty notes on v5)
        await waitFor(() => {
            expect(
                screen.getByRole('button', { name: /keep server/i })
            ).toBeInTheDocument()
        })

        fireEvent.click(screen.getByRole('button', { name: /keep server/i }))

        await waitFor(() => {
            expect(
                screen.queryByText(/sync conflict detected \(server v5 vs base v4\)/i)
            ).not.toBeInTheDocument()
        })

        const notesArea = screen.getByLabelText(
            /analyst notes/i
        ) as HTMLTextAreaElement
        expect(notesArea.value).toBe('')
        expect(useWorkspaceStateStore.getState().sessions[wsId]).toMatchObject({
            notes: '',
            baseServerVersion: 5,
            dirty: false,
        })
        await waitFor(() => {
            expect(
                screen.getByText(/strategy: keep server · v5 → v5/i)
            ).toBeInTheDocument()
        })

        // 2. Edit after resolution -> sync triggers second conflict at v6 -> resolve via Keep Local (KEEP_CLIENT)
        fireEvent.change(notesArea, {
            target: { value: 'Post-KeepServer local edit' },
        })
        await waitFor(
            () => {
                expect(
                    useWorkspaceStateStore.getState().sessions[wsId]?.notes
                ).toBe('Post-KeepServer local edit')
            },
            { timeout: 2000 }
        )

        fireEvent.click(screen.getByRole('button', { name: /sync now/i }))

        await waitFor(() => {
            expect(
                screen.getByText(/sync conflict detected \(server v6 vs base v5\)/i)
            ).toBeInTheDocument()
        })

        fireEvent.click(screen.getByRole('button', { name: /keep local/i }))

        await waitFor(() => {
            expect(
                screen.queryByText(/sync conflict detected \(server v6 vs base v5\)/i)
            ).not.toBeInTheDocument()
        })

        expect(notesArea.value).toBe('Post-KeepServer local edit')
        expect(screen.getByText('Server v7')).toBeInTheDocument()
        expect(useSyncQueueStore.getState().items).toHaveLength(0)
        await waitFor(() => {
            expect(
                screen.getByText(/strategy: keep client · v6 → v7/i)
            ).toBeInTheDocument()
        })
        expect(
            screen.getAllByText('Post-KeepServer local edit').length
        ).toBeGreaterThanOrEqual(1)
    })

    it('regression 17: Merge & Save sends combined server and local notes and updates snapshot history and recovery events', async () => {
        const wsId = 'd1d1d1d1-d1d1-d1d1-d1d1-d1d1d1d1d1d1'
        const conflictId = 'd2d2d2d2-d2d2-d2d2-d2d2-d2d2d2d2d2d2'
        const mergedSnapId = 'd3d3d3d3-d3d3-d3d3-d3d3-d3d3d3d3d3d3'

        const openConflict: ConflictResponse = {
            id: conflictId,
            workspaceId: wsId,
            syncOperationId: 'd4d4d4d4-d4d4-d4d4-d4d4-d4d4d4d4d4d4',
            baseServerVersion: 2,
            serverVersion: 3,
            serverSnapshotId: 'd5d5d5d5-d5d5-d5d5-d5d5-d5d5d5d5d5d5',
            serverSnapshotJson: {
                period: '6',
                notes: 'Merge Test - Server Changes',
                scrollY: 0,
            },
            clientSnapshotJson: {
                period: '6',
                notes: 'Merge Test - Local Changes',
                scrollY: 0,
            },
            status: 'OPEN',
            resolutionStrategy: null,
            resolvedSnapshotId: null,
            resolvedByUserId: null,
            createdAt: '2026-12-05T08:10:00',
            resolvedAt: null,
        }

        const expectedMergedNotes =
            'Merge Test - Server Changes\n---\nMerge Test - Local Changes'
        const mergedSnap: WorkspaceSnapshotResponse = {
            id: mergedSnapId,
            workspaceId: wsId,
            serverVersion: 4,
            schemaVersion: 1,
            snapshotJson: {
                period: '6',
                notes: expectedMergedNotes,
                scrollY: 0,
            },
            reason: 'conflict_merge',
            createdByUserId: mockUser.id,
            deviceSessionId: mockAuthResponse.sessionId,
            createdAt: '2026-12-05T08:11:00',
        }

        let resolved = false
        fetchMock.mockImplementation(async (input, init) => {
            const url = String(input)
            if (
                url.endsWith(
                    `/v1/workspaces/${wsId}/conflicts/${conflictId}/resolve`
                )
            ) {
                const body = JSON.parse(String(init?.body)) as {
                    strategy: string
                    mergedSnapshotJson: { notes?: string }
                }
                expect(body.strategy).toBe('MERGE')
                expect(body.mergedSnapshotJson.notes).toBe(expectedMergedNotes)
                resolved = true
                return jsonResponse({
                    ...openConflict,
                    status: 'RESOLVED',
                    resolutionStrategy: 'MERGE',
                    resolvedSnapshotId: mergedSnapId,
                    resolvedByUserId: mockUser.id,
                    resolvedAt: '2026-12-05T08:11:00',
                })
            }
            if (url.endsWith(`/v1/workspaces/${wsId}/snapshots/${mergedSnapId}`)) {
                return jsonResponse(mergedSnap)
            }
            if (url.includes(`/v1/workspaces/${wsId}/conflicts`)) {
                return jsonResponse({
                    content: resolved ? [] : [openConflict],
                    page: 0,
                    size: 20,
                    totalElements: resolved ? 0 : 1,
                    totalPages: resolved ? 0 : 1,
                })
            }
            if (url.includes(`/v1/workspaces/${wsId}/snapshots`)) {
                return jsonResponse({
                    content: resolved ? [mergedSnap] : [],
                    page: 0,
                    size: 20,
                    totalElements: resolved ? 1 : 0,
                    totalPages: resolved ? 1 : 0,
                })
            }
            if (url.includes(`/v1/workspaces/${wsId}/recovery-events`)) {
                return jsonResponse({
                    content: resolved
                        ? [
                              {
                                  id: 'evt-merge-4',
                                  workspaceId: wsId,
                                  actorUserId: mockUser.id,
                                  deviceSessionId: mockAuthResponse.sessionId,
                                  eventType: 'CONFLICT_RESOLVED',
                                  sourceSnapshotId:
                                      openConflict.serverSnapshotId,
                                  targetSnapshotId: mergedSnapId,
                                  detailsJson: {
                                      strategy: 'MERGE',
                                      previousServerVersion: 3,
                                      resolvedServerVersion: 4,
                                  },
                                  createdAt: '2026-12-05T08:11:00',
                              },
                          ]
                        : [],
                    page: 0,
                    size: 10,
                    totalElements: resolved ? 1 : 0,
                    totalPages: resolved ? 1 : 0,
                })
            }
            if (url.endsWith(`/v1/workspaces/${wsId}`)) {
                return jsonResponse({
                    id: wsId,
                    name: 'Merge Combine WS',
                    dashboardId: 'sales-analytics',
                    clientSlug: 'merge-combine',
                    currentServerVersion: resolved ? 4 : 3,
                    schemaVersion: 1,
                    role: 'OWNER',
                    createdAt: '2026-12-05T08:00:00',
                    updatedAt: '2026-12-05T08:11:00',
                })
            }
            return jsonResponse({}, 404)
        })

        useWorkspaceStore.setState({
            workspaces: [
                {
                    id: wsId,
                    name: 'Merge Combine WS',
                    description: 'Test',
                    dashboardId: 'sales-analytics',
                    currentServerVersion: 3,
                    schemaVersion: 1,
                    role: 'OWNER',
                    updatedAt: '2026-12-05T08:10:00',
                    isDemo: false,
                    syncStatus: 'synced',
                },
            ],
        })
        useWorkspaceStateStore.setState({
            sessions: {
                [wsId]: {
                    period: '6',
                    notes: 'Merge Test - Local Changes',
                    scrollY: 0,
                    lastSaved: '2026-12-05T08:10:00',
                    baseServerVersion: 2,
                    localRevision: 2,
                    dirty: true,
                },
            },
            snapshots: [],
        })
        useSyncQueueStore.getState().setConflicts(wsId, [openConflict])

        renderAppAt([`/workspace/${wsId}`])

        await waitFor(() => {
            expect(
                screen.getByRole('button', { name: /merge & save/i })
            ).toBeInTheDocument()
        })

        const mergeTextarea = screen.getByLabelText(
            /merged notes/i
        ) as HTMLTextAreaElement
        expect(mergeTextarea.value).toBe(expectedMergedNotes)

        fireEvent.click(screen.getByRole('button', { name: /merge & save/i }))

        await waitFor(() => {
            expect(
                screen.queryByText(/sync conflict detected \(server v3 vs base v2\)/i)
            ).not.toBeInTheDocument()
        })

        expect(
            (screen.getByLabelText(/analyst notes/i) as HTMLTextAreaElement)
                .value
        ).toBe(expectedMergedNotes)
        expect(screen.getByText('Server v4')).toBeInTheDocument()
        await waitFor(() => {
            expect(
                screen.getByText(/strategy: merge · v3 → v4/i)
            ).toBeInTheDocument()
        })
    })

    it('regression 18: pending conflict persists across offline refresh, disappears once resolved, does not reappear on online reload, and recovers queue for subsequent edits', async () => {
        const wsId = 'e1e1e1e1-e1e1-e1e1-e1e1-e1e1e1e1e1e1'
        const conflictId = 'e2e2e2e2-e2e2-e2e2-e2e2-e2e2e2e2e2e2'
        const resolvedSnapId = 'e3e3e3e3-e3e3-e3e3-e3e3-e3e3e3e3e3e3'

        const openConflict: ConflictResponse = {
            id: conflictId,
            workspaceId: wsId,
            syncOperationId: 'e4e4e4e4-e4e4-e4e4-e4e4-e4e4e4e4e4e4',
            baseServerVersion: 1,
            serverVersion: 2,
            serverSnapshotId: 'e5e5e5e5-e5e5-e5e5-e5e5-e5e5e5e5e5e5',
            serverSnapshotJson: {
                period: '6',
                notes: 'Server v2',
                scrollY: 0,
            },
            clientSnapshotJson: {
                period: '6',
                notes: 'Offline edit v1',
                scrollY: 0,
            },
            status: 'OPEN',
            resolutionStrategy: null,
            resolvedSnapshotId: null,
            resolvedByUserId: null,
            createdAt: '2026-12-05T08:20:00',
            resolvedAt: null,
        }

        const resolvedSnapV3: WorkspaceSnapshotResponse = {
            id: resolvedSnapId,
            workspaceId: wsId,
            serverVersion: 3,
            schemaVersion: 1,
            snapshotJson: {
                period: '6',
                notes: 'Offline edit v1',
                scrollY: 0,
            },
            reason: 'conflict_keep_client',
            createdByUserId: mockUser.id,
            deviceSessionId: mockAuthResponse.sessionId,
            createdAt: '2026-12-05T08:22:00',
        }

        const postResolveSnapV4: WorkspaceSnapshotResponse = {
            id: 'e6e6e6e6-e6e6-e6e6-e6e6-e6e6e6e6e6e6',
            workspaceId: wsId,
            serverVersion: 4,
            schemaVersion: 1,
            snapshotJson: {
                period: '6',
                notes: 'Fresh post-reload edit',
                scrollY: 0,
            },
            reason: 'sync',
            createdByUserId: mockUser.id,
            deviceSessionId: mockAuthResponse.sessionId,
            createdAt: '2026-12-05T08:24:00',
        }

        let conflictCreated = false
        let isResolved = false
        let syncCalls = 0
        fetchMock.mockImplementation(async (input, init) => {
            const url = String(input)
            if (url.endsWith(`/v1/workspaces/${wsId}/sync`)) {
                syncCalls += 1
                const body = JSON.parse(String(init?.body)) as {
                    idempotencyKey: string
                    baseServerVersion: number
                    localRevision: number
                    schemaVersion: number
                }
                if (!isResolved && body.baseServerVersion === 1) {
                    conflictCreated = true
                    return jsonResponse(
                        {
                            syncOperationId: openConflict.syncOperationId!,
                            workspaceId: wsId,
                            idempotencyKey: body.idempotencyKey,
                            outcome: 'CONFLICT',
                            responseStatus: 409,
                            baseServerVersion: 1,
                            localRevision: body.localRevision,
                            resultingServerVersion: 2,
                            schemaVersion: body.schemaVersion,
                            snapshotId: openConflict.serverSnapshotId,
                            snapshot: null,
                            conflict: openConflict,
                            createdAt: '2026-12-05T08:20:00',
                        },
                        409
                    )
                }
                expect(body.baseServerVersion).toBe(3)
                return jsonResponse({
                    syncOperationId: 'e7e7e7e7-e7e7-e7e7-e7e7-e7e7e7e7e7e7',
                    workspaceId: wsId,
                    idempotencyKey: body.idempotencyKey,
                    outcome: 'SUCCESS',
                    responseStatus: 200,
                    baseServerVersion: 3,
                    localRevision: body.localRevision,
                    resultingServerVersion: 4,
                    schemaVersion: body.schemaVersion,
                    snapshotId: postResolveSnapV4.id,
                    snapshot: postResolveSnapV4,
                    conflict: null,
                    createdAt: '2026-12-05T08:24:00',
                })
            }
            if (
                url.endsWith(
                    `/v1/workspaces/${wsId}/conflicts/${conflictId}/resolve`
                )
            ) {
                isResolved = true
                return jsonResponse({
                    ...openConflict,
                    status: 'RESOLVED',
                    resolutionStrategy: 'KEEP_CLIENT',
                    resolvedSnapshotId: resolvedSnapId,
                    resolvedByUserId: mockUser.id,
                    resolvedAt: '2026-12-05T08:22:00',
                })
            }
            if (url.endsWith(`/v1/workspaces/${wsId}/snapshots/${resolvedSnapId}`)) {
                return jsonResponse(resolvedSnapV3)
            }
            if (url.includes(`/v1/workspaces/${wsId}/conflicts`)) {
                const openList =
                    conflictCreated && !isResolved ? [openConflict] : []
                return jsonResponse({
                    content: openList,
                    page: 0,
                    size: 20,
                    totalElements: openList.length,
                    totalPages: openList.length > 0 ? 1 : 0,
                })
            }
            if (url.includes(`/v1/workspaces/${wsId}/snapshots`)) {
                return jsonResponse({
                    content: isResolved ? [resolvedSnapV3] : [],
                    page: 0,
                    size: 20,
                    totalElements: isResolved ? 1 : 0,
                    totalPages: isResolved ? 1 : 0,
                })
            }
            if (url.includes(`/v1/workspaces/${wsId}/recovery-events`)) {
                return jsonResponse({
                    content: [],
                    page: 0,
                    size: 10,
                    totalElements: 0,
                    totalPages: 0,
                })
            }
            if (url.endsWith(`/v1/workspaces/${wsId}`)) {
                return jsonResponse({
                    id: wsId,
                    name: 'Conflict Reload WS',
                    dashboardId: 'sales-analytics',
                    clientSlug: 'conflict-reload',
                    currentServerVersion: isResolved ? 3 : 2,
                    schemaVersion: 1,
                    role: 'OWNER',
                    createdAt: '2026-12-05T08:00:00',
                    updatedAt: '2026-12-05T08:22:00',
                })
            }
            return jsonResponse({}, 404)
        })

        useWorkspaceStore.setState({
            workspaces: [
                {
                    id: wsId,
                    name: 'Conflict Reload WS',
                    description: 'Test',
                    dashboardId: 'sales-analytics',
                    currentServerVersion: 1,
                    schemaVersion: 1,
                    role: 'OWNER',
                    updatedAt: '2026-12-05T08:00:00',
                    isDemo: false,
                    syncStatus: 'synced',
                },
            ],
        })
        useWorkspaceStateStore.setState({
            sessions: {
                [wsId]: {
                    period: '6',
                    notes: 'Offline edit v1',
                    scrollY: 0,
                    lastSaved: '2026-12-05T08:19:00',
                    baseServerVersion: 1,
                    localRevision: 1,
                    dirty: true,
                },
            },
            snapshots: [],
        })
        useSyncQueueStore.getState().enqueueStateSync(wsId, {
            baseServerVersion: 1,
            localRevision: 1,
            schemaVersion: 1,
            payload: { period: '6', notes: 'Offline edit v1', scrollY: 0 },
        })

        const firstMount = renderAppAt([`/workspace/${wsId}`])

        await waitFor(() => {
            expect(screen.getByText('Conflict Reload WS')).toBeInTheDocument()
        })

        // Sync detects 409 conflict
        fireEvent.click(screen.getByRole('button', { name: /sync now/i }))
        await waitFor(() => {
            expect(
                screen.getByText(/sync conflict detected \(server v2 vs base v1\)/i)
            ).toBeInTheDocument()
        })
        expect(syncCalls).toBe(1)

        // Flush IndexedDB, go offline, unmount, and simulate browser reload while offline
        await flushPendingStorageOperations()
        firstMount.unmount()

        setNavigatorOnline(false)
        useWorkspaceStore.getState().resetForAccountTransition()
        useWorkspaceStateStore.getState().resetForAccountTransition()
        useSyncQueueStore.getState().resetForAccountTransition()
        await useWorkspaceStore.persist.rehydrate()
        await useWorkspaceStateStore.persist.rehydrate()
        await useSyncQueueStore.persist.rehydrate()

        const stopListeners = startAutoSyncListeners()
        const offlineReloadMount = renderAppAt([`/workspace/${wsId}`])

        await waitFor(() => {
            expect(
                screen.getByText(/sync conflict detected \(server v2 vs base v1\)/i)
            ).toBeInTheDocument()
        })
        expect(syncCalls).toBe(1)
        expect(useSyncQueueStore.getState().items[0]?.status).toBe('conflict')

        // Reconnect online and resolve with Keep Local
        setNavigatorOnline(true)
        act(() => {
            window.dispatchEvent(new Event('online'))
        })
        await waitFor(() => {
            expect(syncCalls).toBe(1) // Conflict item is skipped during auto-flush
        })

        fireEvent.click(screen.getByRole('button', { name: /keep local/i }))
        await waitFor(() => {
            expect(
                screen.queryByText(/sync conflict detected \(server v2 vs base v1\)/i)
            ).not.toBeInTheDocument()
        })

        // Simulate online browser reload -> resolved conflict must not reappear
        await flushPendingStorageOperations()
        offlineReloadMount.unmount()
        stopListeners()
        useWorkspaceStore.getState().resetForAccountTransition()
        useWorkspaceStateStore.getState().resetForAccountTransition()
        useSyncQueueStore.getState().resetForAccountTransition()
        await useWorkspaceStore.persist.rehydrate()
        await useWorkspaceStateStore.persist.rehydrate()
        await useSyncQueueStore.persist.rehydrate()

        renderAppAt([`/workspace/${wsId}`])

        await waitFor(() => {
            expect(screen.getByText('Conflict Reload WS')).toBeInTheDocument()
        })
        expect(
            screen.queryByText(/sync conflict detected/i)
        ).not.toBeInTheDocument()
        expect(
            useSyncQueueStore.getState().conflictsByWorkspace[wsId] ?? []
        ).toHaveLength(0)

        // Edit after reload and sync -> cleanly succeeds against Server v3 -> v4
        const notesAfterReload = screen.getByLabelText(
            /analyst notes/i
        ) as HTMLTextAreaElement
        fireEvent.change(notesAfterReload, {
            target: { value: 'Fresh post-reload edit' },
        })
        await waitFor(
            () => {
                expect(
                    useWorkspaceStateStore.getState().sessions[wsId]?.notes
                ).toBe('Fresh post-reload edit')
            },
            { timeout: 2000 }
        )

        fireEvent.click(screen.getByRole('button', { name: /sync now/i }))
        await waitFor(() => {
            expect(syncCalls).toBe(2)
            expect(screen.getByText('Server v4')).toBeInTheDocument()
        })
        expect(useSyncQueueStore.getState().items).toHaveLength(0)
    })

    it('regression 19: multiple offline snapshots and state edits survive offline refresh and sync in chronological order without duplicates', async () => {
        const wsId = 'f1f1f1f1-f1f1-f1f1-f1f1-f1f1f1f1f1f1'

        useWorkspaceStore.setState({
            workspaces: [
                {
                    id: wsId,
                    name: 'Multi Snapshot Offline WS',
                    description: 'Test',
                    dashboardId: 'sales-analytics',
                    clientSlug: 'multi-snap-offline',
                    currentServerVersion: 4,
                    schemaVersion: 1,
                    role: 'OWNER',
                    updatedAt: '2026-12-06T08:00:00',
                    isDemo: false,
                    syncStatus: 'synced',
                },
            ],
        })
        useWorkspaceStateStore.setState({
            sessions: {
                [wsId]: {
                    period: '6',
                    notes: 'Initial server v4',
                    scrollY: 0,
                    lastSaved: '2026-12-06T08:00:00',
                    baseServerVersion: 4,
                    localRevision: 0,
                    dirty: false,
                },
            },
            snapshots: [],
        })

        // Offline phase
        setNavigatorOnline(false)
        fetchMock.mockImplementation(async (input) => {
            const url = String(input)
            if (url.includes(`/v1/workspaces/${wsId}/snapshots`)) {
                throw new TypeError('Offline')
            }
            if (url.includes(`/v1/workspaces/${wsId}/conflicts`)) {
                throw new TypeError('Offline')
            }
            if (url.includes(`/v1/workspaces/${wsId}/recovery-events`)) {
                throw new TypeError('Offline')
            }
            if (url.endsWith(`/v1/workspaces/${wsId}`)) {
                throw new TypeError('Offline')
            }
            throw new TypeError('Offline')
        })

        const firstMount = renderAppAt([`/workspace/${wsId}`])
        await waitFor(() => {
            expect(
                screen.getByText('Multi Snapshot Offline WS')
            ).toBeInTheDocument()
        })

        const notesArea = screen.getByLabelText(
            /analyst notes/i
        ) as HTMLTextAreaElement

        // 1. Edit + Save Snapshot #1 offline
        fireEvent.change(notesArea, { target: { value: 'Offline Snapshot 1' } })
        await waitFor(() => {
            expect(
                useWorkspaceStateStore.getState().sessions[wsId]?.notes
            ).toBe('Offline Snapshot 1')
        })
        fireEvent.click(
            screen.getAllByRole('button', { name: /save snapshot/i })[0]!
        )
        await waitFor(() => {
            expect(
                useWorkspaceStateStore.getState().snapshots.length
            ).toBe(1)
        })

        // Ensure distinct createdAt timestamp for deterministic chronological ordering
        await new Promise((r) => setTimeout(r, 10))

        // 2. Edit + Save Snapshot #2 offline
        fireEvent.change(notesArea, { target: { value: 'Offline Snapshot 2' } })
        await waitFor(() => {
            expect(
                useWorkspaceStateStore.getState().sessions[wsId]?.notes
            ).toBe('Offline Snapshot 2')
        })
        fireEvent.click(
            screen.getAllByRole('button', { name: /save snapshot/i })[0]!
        )
        await waitFor(() => {
            expect(
                useWorkspaceStateStore.getState().snapshots.length
            ).toBe(2)
        })

        // 3. Final offline edit after both snapshots
        fireEvent.change(notesArea, {
            target: { value: 'Post-Snapshot Final Edit' },
        })
        await waitFor(() => {
            expect(
                useWorkspaceStateStore.getState().sessions[wsId]?.notes
            ).toBe('Post-Snapshot Final Edit')
        })

        await flushPendingStorageOperations()
        firstMount.unmount()

        // Simulate offline browser refresh (clear memory without overwriting IndexedDB, then rehydrate)
        useWorkspaceStore.getState().resetForAccountTransition()
        useWorkspaceStateStore.getState().resetForAccountTransition()
        useSyncQueueStore.getState().resetForAccountTransition()
        await useWorkspaceStore.persist.rehydrate()
        await useWorkspaceStateStore.persist.rehydrate()
        await useSyncQueueStore.persist.rehydrate()

        expect(
            useWorkspaceStateStore
                .getState()
                .snapshots.filter((s) => s.workspaceId === wsId)
        ).toHaveLength(2)
        expect(useWorkspaceStateStore.getState().sessions[wsId]).toMatchObject({
            notes: 'Post-Snapshot Final Edit',
            baseServerVersion: 4,
            dirty: true,
        })
        expect(useSyncQueueStore.getState().items).toHaveLength(3)

        const syncOrder: string[] = []
        const seenSnapshotIds = new Set<string>()
        let nextVersion = 4
        const persistedSnapshots: WorkspaceSnapshotResponse[] = []

        const stopListeners = startAutoSyncListeners()
        const reloadMount = renderAppAt([`/workspace/${wsId}`])

        await waitFor(() => {
            expect(
                screen.getAllByText('Pending sync').length
            ).toBe(2)
        })
        expect(
            (screen.getByLabelText(/analyst notes/i) as HTMLTextAreaElement)
                .value
        ).toBe('Post-Snapshot Final Edit')

        // Reconnect online and verify exact sequential replay: snap1 (v5) -> snap2 (v6) -> SYNC_STATE (v7)
        fetchMock.mockImplementation(async (input, init) => {
            const url = String(input)
            if (url.endsWith(`/v1/workspaces/${wsId}/snapshots`) && init?.method === 'POST') {
                const body = JSON.parse(String(init.body)) as {
                    id: string
                    snapshotJson: { notes?: string; period?: string; scrollY?: number }
                    reason?: string
                }
                expect(seenSnapshotIds.has(body.id)).toBe(false)
                seenSnapshotIds.add(body.id)
                nextVersion += 1
                syncOrder.push(`SNAPSHOT:${body.snapshotJson.notes}`)
                const created: WorkspaceSnapshotResponse = {
                    id: body.id,
                    workspaceId: wsId,
                    serverVersion: nextVersion,
                    schemaVersion: 1,
                    snapshotJson: body.snapshotJson,
                    reason: body.reason ?? 'manual',
                    createdByUserId: mockUser.id,
                    deviceSessionId: mockAuthResponse.sessionId,
                    createdAt: `2026-12-06T08:1${nextVersion}:00`,
                }
                persistedSnapshots.unshift(created)
                return jsonResponse(created, 201)
            }
            if (url.endsWith(`/v1/workspaces/${wsId}/sync`)) {
                const body = JSON.parse(String(init?.body)) as {
                    idempotencyKey: string
                    baseServerVersion: number
                    localRevision: number
                    schemaVersion: number
                    snapshotJson: { notes?: string; period?: string; scrollY?: number }
                }
                expect(body.baseServerVersion).toBe(6)
                nextVersion += 1
                syncOrder.push(`SYNC:${body.snapshotJson.notes}`)
                const syncedSnap: WorkspaceSnapshotResponse = {
                    id: 'f2f2f2f2-f2f2-f2f2-f2f2-f2f2f2f2f2f2',
                    workspaceId: wsId,
                    serverVersion: nextVersion,
                    schemaVersion: body.schemaVersion,
                    snapshotJson: body.snapshotJson,
                    reason: 'sync',
                    createdByUserId: mockUser.id,
                    deviceSessionId: mockAuthResponse.sessionId,
                    createdAt: '2026-12-06T08:19:00',
                }
                persistedSnapshots.unshift(syncedSnap)
                return jsonResponse({
                    syncOperationId: 'f3f3f3f3-f3f3-f3f3-f3f3-f3f3f3f3f3f3',
                    workspaceId: wsId,
                    idempotencyKey: body.idempotencyKey,
                    outcome: 'SUCCESS',
                    responseStatus: 200,
                    baseServerVersion: 6,
                    localRevision: body.localRevision,
                    resultingServerVersion: nextVersion,
                    schemaVersion: body.schemaVersion,
                    snapshotId: syncedSnap.id,
                    snapshot: syncedSnap,
                    conflict: null,
                    createdAt: '2026-12-06T08:19:00',
                })
            }
            if (url.includes(`/v1/workspaces/${wsId}/snapshots`)) {
                return jsonResponse({
                    content: persistedSnapshots,
                    page: 0,
                    size: 20,
                    totalElements: persistedSnapshots.length,
                    totalPages: 1,
                })
            }
            if (url.includes(`/v1/workspaces/${wsId}/conflicts`)) {
                return jsonResponse({
                    content: [],
                    page: 0,
                    size: 20,
                    totalElements: 0,
                    totalPages: 0,
                })
            }
            if (url.includes(`/v1/workspaces/${wsId}/recovery-events`)) {
                return jsonResponse({
                    content: [],
                    page: 0,
                    size: 10,
                    totalElements: 0,
                    totalPages: 0,
                })
            }
            if (url.endsWith(`/v1/workspaces/${wsId}`)) {
                return jsonResponse({
                    id: wsId,
                    name: 'Multi Snapshot Offline WS',
                    dashboardId: 'sales-analytics',
                    clientSlug: 'multi-snap-offline',
                    currentServerVersion: nextVersion,
                    schemaVersion: 1,
                    role: 'OWNER',
                    createdAt: '2026-12-06T08:00:00',
                    updatedAt: '2026-12-06T08:19:00',
                })
            }
            return jsonResponse({}, 404)
        })

        setNavigatorOnline(true)
        act(() => {
            window.dispatchEvent(new Event('online'))
        })

        await waitFor(() => {
            expect(useSyncQueueStore.getState().items).toHaveLength(0)
        })

        expect(syncOrder).toEqual([
            'SNAPSHOT:Offline Snapshot 1',
            'SNAPSHOT:Offline Snapshot 2',
            'SYNC:Post-Snapshot Final Edit',
        ])
        expect(screen.getByText('Server v7')).toBeInTheDocument()
        expect(screen.queryByText('Pending sync')).not.toBeInTheDocument()

        stopListeners()
        reloadMount.unmount()
    })

    it('regression 20: preserves queue on 503/network interruption and reconciles 409 duplicate snapshot replay cleanly', async () => {
        const wsId = 'a2a2a2a2-a2a2-a2a2-a2a2-a2a2a2a2a2a2'
        const snap1Id = 'a3a3a3a3-a3a3-a3a3-a3a3-a3a3a3a3a3a3'
        const snap2Id = 'a4a4a4a4-a4a4-a4a4-a4a4-a4a4a4a4a4a4'

        useWorkspaceStore.setState({
            workspaces: [
                {
                    id: wsId,
                    name: 'Interrupted Queue WS',
                    description: 'Test',
                    dashboardId: 'sales-analytics',
                    currentServerVersion: 4,
                    schemaVersion: 1,
                    role: 'OWNER',
                    updatedAt: '2026-12-06T08:00:00',
                    isDemo: false,
                    syncStatus: 'synced',
                },
            ],
        })
        useWorkspaceStateStore.setState({
            sessions: {
                [wsId]: {
                    period: '6',
                    notes: 'Final state after snapshots',
                    scrollY: 10,
                    lastSaved: '2026-12-06T08:02:00',
                    baseServerVersion: 4,
                    localRevision: 3,
                    dirty: true,
                },
            },
            snapshots: [
                {
                    id: snap2Id,
                    workspaceId: wsId,
                    period: '6',
                    notes: 'Second snap',
                    scrollY: 0,
                    createdAt: '2026-12-06T08:01:30',
                    reason: 'manual',
                    syncStatus: 'pending',
                },
                {
                    id: snap1Id,
                    workspaceId: wsId,
                    period: '6',
                    notes: 'First snap',
                    scrollY: 0,
                    createdAt: '2026-12-06T08:01:00',
                    reason: 'manual',
                    syncStatus: 'pending',
                },
            ],
        })

        // Enqueue snap1, snap2, and SYNC_STATE
        useSyncQueueStore.getState().enqueueSnapshotCreate(wsId, snap1Id, 4)
        useSyncQueueStore.getState().enqueueSnapshotCreate(wsId, snap2Id, 4)
        useSyncQueueStore.getState().enqueueStateSync(wsId, {
            baseServerVersion: 4,
            localRevision: 3,
            schemaVersion: 1,
            payload: {
                period: '6',
                notes: 'Final state after snapshots',
                scrollY: 10,
            },
        })
        const originalStateKey = useSyncQueueStore
            .getState()
            .items.find((i) => i.type === 'SYNC_STATE')?.idempotencyKey

        const serverSnap1: WorkspaceSnapshotResponse = {
            id: snap1Id,
            workspaceId: wsId,
            serverVersion: 5,
            schemaVersion: 1,
            snapshotJson: { period: '6', notes: 'First snap', scrollY: 0 },
            reason: 'manual',
            createdByUserId: mockUser.id,
            deviceSessionId: mockAuthResponse.sessionId,
            createdAt: '2026-12-06T08:01:00',
        }
        const serverSnap2: WorkspaceSnapshotResponse = {
            id: snap2Id,
            workspaceId: wsId,
            serverVersion: 6,
            schemaVersion: 1,
            snapshotJson: { period: '6', notes: 'Second snap', scrollY: 0 },
            reason: 'manual',
            createdByUserId: mockUser.id,
            deviceSessionId: mockAuthResponse.sessionId,
            createdAt: '2026-12-06T08:01:30',
        }

        let phase: 'fail-503' | 'replay-409-and-503-sync' | 'sync-retry-ok' =
            'fail-503'
        let syncPostCount = 0
        const seenSyncKeys: string[] = []
        fetchMock.mockImplementation(async (input, init) => {
            const url = String(input)
            if (
                url.endsWith(`/v1/workspaces/${wsId}/snapshots`) &&
                init?.method === 'POST'
            ) {
                const body = JSON.parse(String(init.body)) as { id: string }
                if (body.id === snap1Id) {
                    return jsonResponse(serverSnap1, 201)
                }
                if (body.id === snap2Id) {
                    if (phase === 'fail-503') {
                        return jsonResponse(
                            { status: 503, message: 'Service temporarily unavailable' },
                            503
                        )
                    }
                    // Simulate snap2 had already committed before response dropped -> 409
                    return jsonResponse(
                        { status: 409, message: 'A snapshot with this ID already exists' },
                        409
                    )
                }
            }
            if (url.endsWith(`/v1/workspaces/${wsId}/snapshots/${snap2Id}`)) {
                return jsonResponse(serverSnap2)
            }
            if (url.endsWith(`/v1/workspaces/${wsId}/sync`)) {
                syncPostCount += 1
                const body = JSON.parse(String(init?.body)) as {
                    idempotencyKey: string
                    baseServerVersion: number
                    localRevision: number
                    schemaVersion: number
                    snapshotJson: Record<string, unknown>
                }
                expect(body.baseServerVersion).toBe(6)
                seenSyncKeys.push(body.idempotencyKey)
                if (phase === 'replay-409-and-503-sync') {
                    return jsonResponse(
                        { status: 503, message: 'Transient sync outage' },
                        503
                    )
                }
                const syncedSnap: WorkspaceSnapshotResponse = {
                    id: 'a5a5a5a5-a5a5-a5a5-a5a5-a5a5a5a5a5a5',
                    workspaceId: wsId,
                    serverVersion: 7,
                    schemaVersion: body.schemaVersion,
                    snapshotJson: body.snapshotJson,
                    reason: 'sync',
                    createdByUserId: mockUser.id,
                    deviceSessionId: mockAuthResponse.sessionId,
                    createdAt: '2026-12-06T08:03:00',
                }
                return jsonResponse({
                    syncOperationId: 'a6a6a6a6-a6a6-a6a6-a6a6-a6a6a6a6a6a6',
                    workspaceId: wsId,
                    idempotencyKey: body.idempotencyKey,
                    outcome: 'SUCCESS',
                    responseStatus: 200,
                    baseServerVersion: 6,
                    localRevision: body.localRevision,
                    resultingServerVersion: 7,
                    schemaVersion: body.schemaVersion,
                    snapshotId: syncedSnap.id,
                    snapshot: syncedSnap,
                    conflict: null,
                    createdAt: '2026-12-06T08:03:00',
                })
            }
            return jsonResponse({}, 404)
        })

        // Flush 1: snap1 succeeds (v5), snap2 hits transient 503 -> flush halts safely
        await flushSyncQueue(wsId)

        expect(syncPostCount).toBe(0)
        const remaining = useSyncQueueStore.getState().items
        expect(remaining).toHaveLength(2)
        expect(remaining.find((i) => i.snapshotId === snap2Id)).toMatchObject({
            status: 'pending',
            attempts: 1,
        })
        const updatedSyncItemAfterV5 = remaining.find(
            (i) => i.type === 'SYNC_STATE'
        )
        expect(updatedSyncItemAfterV5).toMatchObject({
            status: 'pending',
            attempts: 0,
            baseServerVersion: 5,
        })
        expect(updatedSyncItemAfterV5?.idempotencyKey).toBeTruthy()
        expect(updatedSyncItemAfterV5?.idempotencyKey).not.toBe(
            originalStateKey
        )

        // Flush 2: snap2 reconciles 409 via GET /snapshots/{snap2Id} (v6), SYNC_STATE hits 503 -> kept pending with attempts=1
        phase = 'replay-409-and-503-sync'
        await flushSyncQueue(wsId)

        expect(syncPostCount).toBe(1)
        expect(useSyncQueueStore.getState().items).toHaveLength(1)
        const pendingSyncRetry = useSyncQueueStore.getState().items[0]
        expect(pendingSyncRetry).toMatchObject({
            type: 'SYNC_STATE',
            status: 'pending',
            attempts: 1,
            baseServerVersion: 6,
        })

        // Flush 3: SYNC_STATE retries with identical idempotencyKey and succeeds (v7)
        phase = 'sync-retry-ok'
        await flushSyncQueue(wsId)

        expect(syncPostCount).toBe(2)
        expect(seenSyncKeys).toHaveLength(2)
        expect(seenSyncKeys[0]).toBe(seenSyncKeys[1])
        expect(useSyncQueueStore.getState().items).toHaveLength(0)
        expect(useWorkspaceStateStore.getState().sessions[wsId]).toMatchObject({
            notes: 'Final state after snapshots',
            baseServerVersion: 7,
            dirty: false,
        })
    })

    it('regression 21: reconcilePendingQueueFromStores preserves chronological snapshot order and retryPendingSnapshotSync reconciles 409 duplicates', async () => {
        const wsId = 'b1b1b1b1-b1b1-b1b1-b1b1-b1b1b1b1b1b1'
        const olderSnapId = 'b2b2b2b2-b2b2-b2b2-b2b2-b2b2b2b2b2b2'
        const newerSnapId = 'b3b3b3b3-b3b3-b3b3-b3b3-b3b3b3b3b3b3'

        useWorkspaceStore.setState({
            workspaces: [
                {
                    id: wsId,
                    name: 'Reconcile Order & Retry 409 WS',
                    description: 'Test',
                    dashboardId: 'sales-analytics',
                    currentServerVersion: 1,
                    schemaVersion: 1,
                    role: 'OWNER',
                    updatedAt: '2026-12-06T08:00:00',
                    isDemo: false,
                    syncStatus: 'synced',
                },
            ],
        })

        // Store snapshots newest-first (as createSnapshotRemote prepends them), with queue initially empty
        useWorkspaceStateStore.setState({
            sessions: {
                [wsId]: {
                    period: '6',
                    notes: 'Newer notes',
                    scrollY: 0,
                    lastSaved: '2026-12-06T08:02:00',
                    baseServerVersion: 1,
                    localRevision: 2,
                    dirty: false,
                },
            },
            snapshots: [
                {
                    id: newerSnapId,
                    workspaceId: wsId,
                    period: '6',
                    notes: 'Newer notes',
                    scrollY: 0,
                    createdAt: '2026-12-06T08:02:00.000Z',
                    reason: 'manual',
                    syncStatus: 'pending',
                },
                {
                    id: olderSnapId,
                    workspaceId: wsId,
                    period: '6',
                    notes: 'Older notes',
                    scrollY: 0,
                    createdAt: '2026-12-06T08:01:00.000Z',
                    reason: 'manual',
                    syncStatus: 'pending',
                },
            ],
        })

        // 1. Test retryPendingSnapshotSync recovering from 409 on olderSnapId
        const olderServerSnap: WorkspaceSnapshotResponse = {
            id: olderSnapId,
            workspaceId: wsId,
            serverVersion: 2,
            schemaVersion: 1,
            snapshotJson: { period: '6', notes: 'Older notes', scrollY: 0 },
            reason: 'manual',
            createdByUserId: mockUser.id,
            deviceSessionId: mockAuthResponse.sessionId,
            createdAt: '2026-12-06T08:01:00.000Z',
        }
        const newerServerSnap: WorkspaceSnapshotResponse = {
            id: newerSnapId,
            workspaceId: wsId,
            serverVersion: 3,
            schemaVersion: 1,
            snapshotJson: { period: '6', notes: 'Newer notes', scrollY: 0 },
            reason: 'manual',
            createdByUserId: mockUser.id,
            deviceSessionId: mockAuthResponse.sessionId,
            createdAt: '2026-12-06T08:02:00.000Z',
        }

        const postOrder: string[] = []
        fetchMock.mockImplementation(async (input, init) => {
            const url = String(input)
            if (
                url.endsWith(`/v1/workspaces/${wsId}/snapshots`) &&
                init?.method === 'POST'
            ) {
                const body = JSON.parse(String(init.body)) as { id: string }
                postOrder.push(body.id)
                if (body.id === olderSnapId) {
                    return jsonResponse(
                        { status: 409, message: 'Already exists' },
                        409
                    )
                }
                return jsonResponse(newerServerSnap, 201)
            }
            if (url.endsWith(`/v1/workspaces/${wsId}/snapshots/${olderSnapId}`)) {
                return jsonResponse(olderServerSnap)
            }
            return jsonResponse({}, 404)
        })

        // First mark olderSnapId synced via manual retryPendingSnapshotSync 409 path
        const manualRetryRes = await useWorkspaceStateStore
            .getState()
            .retryPendingSnapshotSync(wsId, olderSnapId)
        expect(manualRetryRes).toMatchObject({
            ok: true,
            synced: true,
            snapshot: { id: olderSnapId, serverVersion: 2, syncStatus: 'synced' },
        })

        // Reset olderSnapId back to pending and clear queue to also verify chronological reconciliation order
        useWorkspaceStateStore.setState((state) => ({
            snapshots: state.snapshots.map((s) =>
                s.id === olderSnapId
                    ? { ...s, syncStatus: 'pending', serverVersion: undefined }
                    : s
            ),
        }))
        useWorkspaceStore.getState().setWorkspaceServerVersion(wsId, 1)
        postOrder.length = 0

        await flushSyncQueue(wsId)

        expect(postOrder).toEqual([olderSnapId, newerSnapId])
        expect(useSyncQueueStore.getState().items).toHaveLength(0)
        expect(
            useWorkspaceStateStore
                .getState()
                .snapshots.every((s) => s.syncStatus === 'synced')
        ).toBe(true)
    })

    it('regression 22: syncs full v2 operational state across offline rehydrate, snapshots, sync, and conflict resolution with persistent mergeDrafts', async () => {
        useAuthStore.getState().setSessionFromAuthResponse(mockAuthResponse)
        const wsId = 'ws-p0-batch1-sync'

        const remoteWorkspace: WorkspaceResponse = {
            id: wsId,
            name: 'P0 Batch 1 Sync Board',
            dashboardId: 'sales-analytics',
            clientSlug: 'p0-sync',
            currentServerVersion: 2,
            schemaVersion: 2,
            role: 'OWNER',
            createdAt: '2026-12-06T09:00:00.000Z',
            updatedAt: '2026-12-06T09:00:00.000Z',
        }

        useWorkspaceStore.setState({
            workspaces: [
                {
                    ...remoteWorkspace,
                    description: 'sales-analytics · p0-sync',
                    syncStatus: 'synced',
                },
            ],
        })
        useWorkspaceStateStore.setState({
            sessions: {
                [wsId]: {
                    period: '6',
                    notes: 'Base server v2 notes',
                    scrollY: 50,
                    lastSaved: '2026-12-06T09:00:00.000Z',
                    baseServerVersion: 2,
                    localRevision: 0,
                    dirty: false,
                    schemaVersion: 2,
                    workflowStage: 'analysis',
                },
            },
        })

        // 1. Offline operational edits + manual snapshot
        setNavigatorOnline(false)
        fetchMock.mockRejectedValue(new TypeError('Offline'))
        useWorkspaceStateStore.getState().updateSession(wsId, {
            period: '12',
            notes: 'Offline v2 notes',
            scrollY: 310,
            workflowStage: 'review',
            selectedComponents: {
                chartMetric: 'orders',
                selectedRegion: 'South',
            },
            calculations: {
                growthAdjustmentPct: 18,
                targetMarginPct: 30,
                projectedRevenue: 820000,
                estimatedMargin: 246000,
            },
            uiPosition: {
                scrollY: 310,
                notesSelectionStart: 0,
                notesSelectionEnd: 7,
            },
            pendingAction: {
                type: 'workspace_edit',
                targetId: wsId,
                label: 'Offline review pass',
            },
        })

        const offlineSnap = await useWorkspaceStateStore
            .getState()
            .createSnapshotRemote(wsId, 'manual')
        expect(offlineSnap.ok).toBe(true)
        expect(offlineSnap.synced).toBe(false)

        // Subsequent offline operational change after snapshot keeps SYNC_STATE pending
        useWorkspaceStateStore.getState().updateSession(wsId, {
            notes: 'Offline v2 post-snapshot notes',
            workflowStage: 'ready',
            uiPosition: {
                scrollY: 310,
                notesSelectionStart: 0,
                notesSelectionEnd: 7,
            },
        })

        await flushPendingStorageOperations()
        runWithPersistenceSuppressed(() => {
            useWorkspaceStateStore.setState({ sessions: {}, snapshots: [] })
            useSyncQueueStore.setState({ items: [], conflictsByWorkspace: {} })
        })
        await useWorkspaceStateStore.persist.rehydrate()
        await useSyncQueueStore.persist.rehydrate()

        // 2. Reconnect: first snapshot syncs as v3 (schemaVersion 2), then SYNC_STATE collides with concurrent v4 on server
        setNavigatorOnline(true)
        const capturedBodies: Array<{ endpoint: string; body: Record<string, unknown> }> = []
        const conflictId = 'conflict-v2-p0-batch1'

        fetchMock.mockImplementation(async (input, init) => {
            const url = String(input)
            if (url.endsWith(`/v1/workspaces/${wsId}/snapshots`) && init?.method === 'POST') {
                const body = JSON.parse(String(init.body)) as Record<string, unknown>
                capturedBodies.push({ endpoint: 'snapshot', body })
                return jsonResponse(
                    {
                        id: String(body.id),
                        workspaceId: wsId,
                        serverVersion: 3,
                        schemaVersion: 2,
                        snapshotJson: body.snapshotJson,
                        reason: 'manual',
                        createdByUserId: mockUser.id,
                        deviceSessionId: mockAuthResponse.sessionId,
                        createdAt: '2026-12-06T09:05:00.000Z',
                    },
                    201
                )
            }
            if (url.endsWith(`/v1/workspaces/${wsId}/sync`) && init?.method === 'POST') {
                const body = JSON.parse(String(init.body)) as Record<string, unknown>
                capturedBodies.push({ endpoint: 'sync', body })
                return jsonResponse(
                    {
                        syncOperationId: 'sync-op-v2-conflict',
                        workspaceId: wsId,
                        idempotencyKey: String(body.idempotencyKey),
                        outcome: 'CONFLICT',
                        responseStatus: 409,
                        baseServerVersion: Number(body.baseServerVersion),
                        localRevision: Number(body.localRevision),
                        resultingServerVersion: 4,
                        schemaVersion: 2,
                        snapshotId: null,
                        snapshot: null,
                        conflict: {
                            id: conflictId,
                            workspaceId: wsId,
                            syncOperationId: 'sync-op-v2-conflict',
                            baseServerVersion: 3,
                            serverVersion: 4,
                            serverSnapshotId: 'snap-server-v4',
                            serverSnapshotJson: {
                                period: '6',
                                notes: 'Concurrent server v4 notes',
                                scrollY: 90,
                                workflowStage: 'ready',
                                selectedComponents: {
                                    chartMetric: 'revenue',
                                    selectedRegion: 'North',
                                },
                            },
                            clientSnapshotJson: body.snapshotJson as WorkspaceSnapshotPayload,
                            status: 'OPEN',
                            resolutionStrategy: null,
                            resolvedSnapshotId: null,
                            resolvedByUserId: null,
                            createdAt: '2026-12-06T09:06:00.000Z',
                            resolvedAt: null,
                        },
                        createdAt: '2026-12-06T09:06:00.000Z',
                    },
                    409
                )
            }
            if (
                url.endsWith(`/v1/workspaces/${wsId}/conflicts/${conflictId}/resolve`) &&
                init?.method === 'POST'
            ) {
                const body = JSON.parse(String(init.body)) as {
                    strategy: string
                    mergedSnapshotJson: WorkspaceSnapshotPayload
                    schemaVersion: number
                }
                capturedBodies.push({
                    endpoint: 'resolve',
                    body: body as unknown as Record<string, unknown>,
                })
                return jsonResponse({
                    id: conflictId,
                    workspaceId: wsId,
                    syncOperationId: 'sync-op-v2-conflict',
                    baseServerVersion: 3,
                    serverVersion: 4,
                    serverSnapshotId: 'snap-server-v4',
                    serverSnapshotJson: {
                        period: '6',
                        notes: 'Concurrent server v4 notes',
                        scrollY: 90,
                        workflowStage: 'ready',
                    },
                    clientSnapshotJson: body.mergedSnapshotJson,
                    status: 'RESOLVED',
                    resolutionStrategy: 'MERGE',
                    resolvedSnapshotId: 'snap-merged-v5',
                    resolvedByUserId: mockUser.id,
                    createdAt: '2026-12-06T09:06:00.000Z',
                    resolvedAt: '2026-12-06T09:07:00.000Z',
                })
            }
            if (url.endsWith(`/v1/workspaces/${wsId}/snapshots/snap-merged-v5`)) {
                const resolveCall = capturedBodies.find(
                    (c) => c.endpoint === 'resolve'
                )
                return jsonResponse({
                    id: 'snap-merged-v5',
                    workspaceId: wsId,
                    serverVersion: 5,
                    schemaVersion: 2,
                    snapshotJson: resolveCall?.body.mergedSnapshotJson,
                    reason: 'conflict_merge',
                    createdByUserId: mockUser.id,
                    deviceSessionId: mockAuthResponse.sessionId,
                    createdAt: '2026-12-06T09:07:00.000Z',
                })
            }
            return jsonResponse({}, 404)
        })

        await flushSyncQueue(wsId)

        // Verify both snapshot and sync payloads preserved full v2 operational fields
        const snapCall = capturedBodies.find((c) => c.endpoint === 'snapshot')
        const syncCall = capturedBodies.find((c) => c.endpoint === 'sync')
        expect(snapCall?.body.schemaVersion).toBe(2)
        expect(snapCall?.body.snapshotJson).toMatchObject({
            period: '12',
            notes: 'Offline v2 notes',
            workflowStage: 'review',
            selectedComponents: { chartMetric: 'orders', selectedRegion: 'South' },
            calculations: { growthAdjustmentPct: 18, targetMarginPct: 30 },
        })
        expect(syncCall?.body.schemaVersion).toBe(2)
        expect(syncCall?.body.snapshotJson).toMatchObject({
            notes: 'Offline v2 post-snapshot notes',
            workflowStage: 'ready',
            uiPosition: {
                scrollY: 310,
                notesSelectionStart: 0,
                notesSelectionEnd: 7,
            },
        })

        // Save unfinished mergeDraft, verify it survives rehydrate, then resolve conflict
        useWorkspaceStateStore.getState().setMergeDraft(conflictId, {
            workspaceId: wsId,
            notes: 'Merged v4 + offline notes',
            workflowStage: 'ready',
            selectedComponents: { chartMetric: 'orders', selectedRegion: 'North' },
            calculations: { growthAdjustmentPct: 18, targetMarginPct: 30 },
        })
        await flushPendingStorageOperations()
        runWithPersistenceSuppressed(() => {
            useWorkspaceStateStore.setState({ mergeDrafts: {} })
        })
        await useWorkspaceStateStore.persist.rehydrate()
        expect(
            useWorkspaceStateStore.getState().mergeDrafts[conflictId]?.notes
        ).toBe('Merged v4 + offline notes')

        const openConflict =
            useSyncQueueStore.getState().conflictsByWorkspace[wsId]![0]!
        await resolveWorkspaceConflict(wsId, openConflict, {
            strategy: 'MERGE',
            schemaVersion: 2,
            mergedSnapshotJson: {
                period: '12',
                notes: 'Merged v4 + offline notes',
                scrollY: 310,
                workflowStage: 'ready',
                selectedComponents: {
                    chartMetric: 'orders',
                    selectedRegion: 'North',
                },
                calculations: {
                    growthAdjustmentPct: 18,
                    targetMarginPct: 30,
                },
            },
        })

        // Resolved session retains merged v2 state and clears conflictId's mergeDraft
        expect(useWorkspaceStateStore.getState().sessions[wsId]).toMatchObject({
            notes: 'Merged v4 + offline notes',
            baseServerVersion: 5,
            dirty: false,
            schemaVersion: 2,
            workflowStage: 'ready',
            selectedComponents: { chartMetric: 'orders', selectedRegion: 'North' },
        })
        expect(
            useWorkspaceStateStore.getState().mergeDrafts[conflictId]
        ).toBeUndefined()
    })

    it('P0 Batch 2: locks Batch 2 controls on conflict, persists operational merge drafts across remount, and merges full v2 state via UI', async () => {
        const wsId = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd'
        const conflictId = 'conflict-ui-v2-merge'

        const openConflict: ConflictResponse = {
            id: conflictId,
            workspaceId: wsId,
            syncOperationId: 'sync-ui-v2-1',
            baseServerVersion: 3,
            serverVersion: 4,
            serverSnapshotId: 'snap-server-v4-ui',
            serverSnapshotJson: {
                period: '12',
                notes: 'Server operational draft',
                scrollY: 120,
                workflowStage: 'review',
                selectedComponents: {
                    chartMetric: 'revenue',
                    selectedRegion: 'West',
                },
                calculations: {
                    growthAdjustmentPct: 12,
                    targetMarginPct: 22,
                    projectedRevenue: 842240,
                    estimatedMargin: 185293,
                },
            },
            clientSnapshotJson: {
                period: '6',
                notes: 'Local operational draft',
                scrollY: 200,
                workflowStage: 'analysis',
                selectedComponents: {
                    chartMetric: 'orders',
                    selectedRegion: 'North',
                },
                calculations: {
                    growthAdjustmentPct: 15,
                    targetMarginPct: 25,
                    projectedRevenue: 433550,
                    estimatedMargin: 108388,
                },
                uiPosition: {
                    scrollY: 200,
                    notesSelectionStart: 0,
                    notesSelectionEnd: 5,
                },
                pendingAction: {
                    type: 'workspace_edit',
                    targetId: wsId,
                    label: 'Finish West vs North comparison',
                },
            },
            status: 'OPEN',
            resolutionStrategy: null,
            resolvedSnapshotId: null,
            resolvedByUserId: null,
            createdAt: '2026-12-06T09:10:00.000Z',
            resolvedAt: null,
        }

        const wsResponse: WorkspaceResponse = {
            id: wsId,
            name: 'Batch 2 Conflict Workspace',
            dashboardId: 'sales-analytics',
            clientSlug: 'batch-2-conflict',
            currentServerVersion: 4,
            schemaVersion: 2,
            role: 'OWNER',
            createdAt: '2026-12-01T10:00:00.000Z',
            updatedAt: '2026-12-06T09:10:00.000Z',
        }

        useWorkspaceStore.setState({
            workspaces: [
                {
                    id: wsId,
                    name: wsResponse.name,
                    description: 'sales-analytics · batch-2-conflict',
                    dashboardId: 'sales-analytics',
                    clientSlug: 'batch-2-conflict',
                    currentServerVersion: 4,
                    schemaVersion: 2,
                    role: 'OWNER',
                    updatedAt: wsResponse.updatedAt,
                    isDemo: false,
                    syncStatus: 'synced',
                },
            ],
        })

        useWorkspaceStateStore.setState({
            sessions: {
                [wsId]: {
                    period: '6',
                    notes: 'Local operational draft',
                    scrollY: 200,
                    lastSaved: '2026-12-06T09:05:00.000Z',
                    baseServerVersion: 3,
                    localRevision: 2,
                    dirty: true,
                    schemaVersion: 2,
                    workflowStage: 'analysis',
                    selectedComponents: {
                        chartMetric: 'orders',
                        selectedRegion: 'North',
                    },
                    calculations: {
                        growthAdjustmentPct: 15,
                        targetMarginPct: 25,
                    },
                    pendingAction: {
                        type: 'workspace_edit',
                        targetId: wsId,
                        label: 'Finish West vs North comparison',
                    },
                },
            },
        })

        useSyncQueueStore.getState().setConflicts(wsId, [openConflict])

        let capturedResolveBody: Record<string, unknown> | null = null
        let isResolved = false

        fetchMock.mockImplementation(async (input, init) => {
            const url = String(input)
            if (url.endsWith(`/v1/workspaces/${wsId}/conflicts/${conflictId}/resolve`)) {
                capturedResolveBody = JSON.parse(String(init?.body)) as Record<
                    string,
                    unknown
                >
                isResolved = true
                return jsonResponse({
                    ...openConflict,
                    status: 'RESOLVED',
                    resolutionStrategy: 'MERGE',
                    resolvedSnapshotId: 'snap-ui-merged-v5',
                    resolvedByUserId: mockUser.id,
                    resolvedAt: '2026-12-06T09:15:00.000Z',
                })
            }
            if (url.endsWith(`/v1/workspaces/${wsId}/snapshots/snap-ui-merged-v5`)) {
                return jsonResponse({
                    id: 'snap-ui-merged-v5',
                    workspaceId: wsId,
                    serverVersion: 5,
                    schemaVersion: 2,
                    snapshotJson: capturedResolveBody?.mergedSnapshotJson,
                    reason: 'conflict_merge',
                    createdByUserId: mockUser.id,
                    deviceSessionId: mockAuthResponse.sessionId,
                    createdAt: '2026-12-06T09:15:00.000Z',
                })
            }
            if (url.includes(`/v1/workspaces/${wsId}/conflicts`)) {
                return jsonResponse({
                    content: isResolved ? [] : [openConflict],
                    page: 0,
                    size: 20,
                    totalElements: isResolved ? 0 : 1,
                    totalPages: isResolved ? 0 : 1,
                })
            }
            if (url.includes(`/v1/workspaces/${wsId}/snapshots`)) {
                return jsonResponse({
                    content: [],
                    page: 0,
                    size: 20,
                    totalElements: 0,
                    totalPages: 0,
                })
            }
            if (url.includes(`/v1/workspaces/${wsId}/recovery-events`)) {
                return jsonResponse({
                    content: [],
                    page: 0,
                    size: 20,
                    totalElements: 0,
                    totalPages: 0,
                })
            }
            if (url.endsWith(`/v1/workspaces/${wsId}`)) {
                return jsonResponse(wsResponse)
            }
            return jsonResponse({}, 404)
        })

        const view = renderAppAt([`/workspace/${wsId}`])

        await waitFor(() => {
            expect(
                screen.getByText(/sync conflict detected \(server v4 vs base v3\)/i)
            ).toBeInTheDocument()
        })

        // Verify Server & Local comparison displays operational summary metadata
        expect(
            screen.getByText(/Stage: Review · Chart: Revenue · Region: West/i)
        ).toBeInTheDocument()
        expect(
            screen.getByText(/Stage: Analysis · Chart: Orders · Region: North/i)
        ).toBeInTheDocument()

        // Verify all workspace editor controls remain locked while conflict is open
        expect(screen.getByLabelText('Workflow stage')).toBeDisabled()
        expect(screen.getByRole('button', { name: /^orders$/i })).toBeDisabled()
        expect(screen.getByRole('button', { name: /^north$/i })).toBeDisabled()
        expect(screen.getByLabelText(/growth adjustment \(%\)/i)).toBeDisabled()
        expect(screen.getByLabelText(/target margin \(%\)/i)).toBeDisabled()
        expect(
            screen.getByRole('textbox', { name: /pending workflow action/i })
        ).toBeDisabled()

        // Edit operational merge draft fields before resolving
        fireEvent.change(
            screen.getByLabelText(/merged notes \(used if you choose/i),
            { target: { value: 'Combined East + North operational plan' } }
        )
        fireEvent.change(screen.getByLabelText('Merged workflow stage'), {
            target: { value: 'ready' },
        })
        fireEvent.change(screen.getByLabelText('Merged chart metric'), {
            target: { value: 'orders' },
        })
        fireEvent.change(screen.getByLabelText('Merged selected region'), {
            target: { value: 'East' },
        })
        fireEvent.change(screen.getByLabelText('Merged growth (%)'), {
            target: { value: '20' },
        })
        fireEvent.change(screen.getByLabelText('Merged margin (%)'), {
            target: { value: '30' },
        })

        // Unmount and remount to verify persisted mergeDraft restores unfinished operational edits
        view.unmount()
        renderAppAt([`/workspace/${wsId}`])

        await waitFor(() => {
            expect(
                screen.getByLabelText(/merged notes \(used if you choose/i)
            ).toHaveValue('Combined East + North operational plan')
        })
        expect(screen.getByLabelText('Merged workflow stage')).toHaveValue(
            'ready'
        )
        expect(screen.getByLabelText('Merged chart metric')).toHaveValue(
            'orders'
        )
        expect(screen.getByLabelText('Merged selected region')).toHaveValue(
            'East'
        )
        expect(screen.getByLabelText('Merged growth (%)')).toHaveValue(20)
        expect(screen.getByLabelText('Merged margin (%)')).toHaveValue(30)

        // Resolve via Merge & Save
        fireEvent.click(screen.getByRole('button', { name: /merge & save/i }))

        await waitFor(() => {
            expect(
                screen.queryByText(/sync conflict detected/i)
            ).not.toBeInTheDocument()
        })

        expect(capturedResolveBody).toMatchObject({
            strategy: 'MERGE',
            schemaVersion: 2,
            mergedSnapshotJson: {
                notes: 'Combined East + North operational plan',
                workflowStage: 'ready',
                selectedComponents: {
                    chartMetric: 'orders',
                    selectedRegion: 'East',
                },
                calculations: {
                    growthAdjustmentPct: 20,
                    targetMarginPct: 30,
                },
                uiPosition: {
                    scrollY: 200,
                    notesSelectionStart: 0,
                    notesSelectionEnd: 5,
                },
                pendingAction: {
                    type: 'workspace_edit',
                    targetId: wsId,
                    label: 'Finish West vs North comparison',
                },
            },
        })
        expect(
            useWorkspaceStateStore.getState().mergeDrafts[conflictId]
        ).toBeUndefined()

        // Editor controls unlock after conflict resolution and reflect merged v2 state
        expect(screen.getByLabelText('Workflow stage')).not.toBeDisabled()
        expect(screen.getByLabelText('Workflow stage')).toHaveValue('ready')
        expect(screen.getByRole('button', { name: /^orders$/i })).toHaveAttribute(
            'aria-pressed',
            'true'
        )
        expect(screen.getByRole('button', { name: /^east$/i })).toHaveAttribute(
            'aria-pressed',
            'true'
        )
        expect(screen.getByLabelText(/growth adjustment \(%\)/i)).toHaveValue(
            20
        )
    })
})

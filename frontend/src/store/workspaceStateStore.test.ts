
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { openDB } from 'idb'
import {
    buildSnapshotPayload,
    mapSnapshotResponse,
    resolvePayloadSchemaVersion,
    useWorkspaceStateStore,
    STATE_ENGINE_STORAGE_KEY,
} from './workspaceStateStore'
import {
    flushPendingStorageOperations,
    getScopedStorageKey,
    resetDbConnectionForTests,
    runWithPersistenceSuppressed,
    setActiveStorageScope,
} from './indexedDbStorage'
import { useStorageStatusStore } from './storageStatusStore'
import { useAuthStore, AUTH_STORAGE_KEY } from './authStore'
import { useWorkspaceStore } from './workspaceStore'
import { useSyncQueueStore, SYNC_QUEUE_STORAGE_KEY } from './syncQueueStore'
import { resetApiClientForTests } from '../api/client'
import { flushSyncQueue, resetSyncEngineForTests } from '../services/syncEngine'
import type { AuthResponse } from '../api/types'

const GUEST_STATE_ENGINE_KEY = `${STATE_ENGINE_STORAGE_KEY}:guest`

const ownerAuth: AuthResponse = {
    accessToken: 'owner-access',
    refreshToken: 'owner-refresh',
    tokenType: 'Bearer',
    expiresIn: 900,
    sessionId: 'sess-owner-1',
    user: {
        id: 'owner-user-1',
        email: 'owner@flowback.dev',
        displayName: 'Owner User',
        active: true,
        createdAt: '2026-12-01T00:00:00',
        updatedAt: '2026-12-01T00:00:00',
    },
}

describe('workspaceStateStore', () => {
    const fetchMock = vi.fn<typeof fetch>()

    beforeEach(async () => {
        resetApiClientForTests()
        resetSyncEngineForTests()
        window.localStorage.removeItem(AUTH_STORAGE_KEY)
        fetchMock.mockReset()
        vi.stubGlobal('fetch', fetchMock)

        await flushPendingStorageOperations()
        await resetDbConnectionForTests()

        useAuthStore.setState({
            accessToken: null,
            refreshToken: null,
            sessionId: null,
            user: null,
            isAuthenticated: false,
            isBootstrapping: false,
            hasBootstrapped: true,
            isSubmitting: false,
            authError: null,
            validationErrors: null,
        })
        useWorkspaceStore.getState().resetToLocalEmpty()
        useSyncQueueStore.getState().resetForTests()

        // Keep these tests isolated in the guest storage partition by default.
        setActiveStorageScope('guest')

        const db = await openDB('flowback-storage', 1, {
            upgrade(database) {
                if (!database.objectStoreNames.contains('zustand')) {
                    database.createObjectStore('zustand')
                }
            },
        })

        await db.clear('zustand')
        db.close()

        useWorkspaceStateStore.setState({
            sessions: {},
            snapshots: [],
            snapshotPaginationByWorkspace: {},
            recoveryEventsByWorkspace: {},
            recoveryEventPaginationByWorkspace: {},
            pendingEditorWorkspaces: {},
            mergeDrafts: {},
            recoveryCount: 0,
            isLoadingSnapshots: false,
            snapshotSyncError: null,
            isLoadingRecoveryEvents: false,
            recoveryEventsError: null,
        })

        useStorageStatusStore
            .getState()
            .resetKeyForTests(STATE_ENGINE_STORAGE_KEY, true)
        useStorageStatusStore
            .getState()
            .resetKeyForTests(SYNC_QUEUE_STORAGE_KEY, true)
    })

    afterEach(async () => {
        resetSyncEngineForTests()
        await flushPendingStorageOperations()
        Object.defineProperty(window.navigator, 'onLine', {
            configurable: true,
            value: true,
        })
        vi.unstubAllGlobals()
    })

    it('updates session fields cleanly and normalizes invalid period or scrollY', () => {
        const { updateSession } = useWorkspaceStateStore.getState()

        updateSession('ws-1', {
            period: '12',
            notes: 'Initial observation',
            scrollY: 320,
        })

        let session =
            useWorkspaceStateStore.getState().sessions['ws-1']

        expect(session).toMatchObject({
            period: '12',
            notes: 'Initial observation',
            scrollY: 320,
        })

        expect(session?.lastSaved).toBeTruthy()

        updateSession('ws-1', {
            period: '999',
            scrollY: -50,
        })

        session =
            useWorkspaceStateStore.getState().sessions['ws-1']

        expect(session?.period).toBe('6')
        expect(session?.scrollY).toBe(0)
    })

    it('creates a manual snapshot and restores it with a pre-restore safety backup', () => {
        const store = useWorkspaceStateStore.getState()

        store.updateSession('ws-1', {
            period: '3',
            notes: 'Snapshot v1 notes',
            scrollY: 150,
        })

        const snap1 = store.createSnapshot('ws-1')

        expect(snap1).not.toBeNull()

        store.updateSession('ws-1', {
            period: '12',
            notes: 'Current unsaved draft before restore',
            scrollY: 480,
        })

        const result = useWorkspaceStateStore
            .getState()
            .restoreSnapshot(snap1!.id)

        expect(result.ok).toBe(true)
        expect(result.backupSnapshot).toBeDefined()
        expect(result.backupSnapshot?.reason).toBe('pre-restore')

        expect(result.backupSnapshot?.notes).toBe(
            'Current unsaved draft before restore'
        )

        expect(result.backupSnapshot?.scrollY).toBe(480)

        const state = useWorkspaceStateStore.getState()

        expect(state.sessions['ws-1']).toMatchObject({
            period: '3',
            notes: 'Snapshot v1 notes',
            scrollY: 150,
        })

        expect(state.snapshots).toHaveLength(2)
        expect(state.snapshots[0]?.reason).toBe('pre-restore')
        expect(state.recoveryCount).toBe(1)
    })

    it('handles missing snapshots gracefully without altering current session', () => {
        useWorkspaceStateStore.getState().updateSession('ws-1', {
            period: '6',
            notes: 'Keep me safe',
            scrollY: 100,
        })

        const result = useWorkspaceStateStore
            .getState()
            .restoreSnapshot('non-existent-id')

        expect(result.ok).toBe(false)
        expect(result.error).toBeTruthy()

        expect(
            useWorkspaceStateStore.getState().sessions['ws-1']?.notes
        ).toBe('Keep me safe')

        expect(
            useWorkspaceStateStore.getState().recoveryCount
        ).toBe(0)
    })

    it('rehydrates existing persisted sessions and snapshots from IndexedDB', async () => {
        const persisted = JSON.stringify({
            state: {
                sessions: {
                    'ws-persisted': {
                        period: '12',
                        notes: 'Recovered from IDB',
                        scrollY: 275,
                        lastSaved: '2026-11-30T10:00:00.000Z',
                    },
                },
                snapshots: [
                    {
                        id: 'snap-persisted-1',
                        workspaceId: 'ws-persisted',
                        period: '12',
                        notes: 'Old snapshot',
                        scrollY: 120,
                        createdAt: '2026-11-30T09:00:00.000Z',
                    },
                ],
                recoveryCount: 2,
            },
            version: 0,
        })

        const db = await openDB('flowback-storage', 1)

        await db.put(
            'zustand',
            persisted,
            GUEST_STATE_ENGINE_KEY
        )

        db.close()

        useStorageStatusStore
            .getState()
            .resetKeyForTests(STATE_ENGINE_STORAGE_KEY, false)

        await useWorkspaceStateStore.persist.rehydrate()

        const state = useWorkspaceStateStore.getState()

        const status =
            useStorageStatusStore.getState().byKey[STATE_ENGINE_STORAGE_KEY]

        expect(status?.hasHydrated).toBe(true)

        expect(
            state.sessions['ws-persisted']?.notes
        ).toBe('Recovered from IDB')

        expect(state.sessions['ws-persisted']?.scrollY).toBe(275)
        expect(state.snapshots).toHaveLength(1)
        expect(state.recoveryCount).toBe(2)
    })

    it('restores snapshot with preserved baseServerVersion, incremented localRevision, dirty=true, and deduplicated SYNC_STATE', () => {
        const wsId = 'ws-server-1'
        useAuthStore.getState().setSessionFromAuthResponse(ownerAuth)
        useWorkspaceStore.setState({
            workspaces: [
                {
                    id: wsId,
                    name: 'Writable Server Workspace',
                    description: 'Test',
                    currentServerVersion: 5,
                    schemaVersion: 2,
                    role: 'EDITOR',
                    updatedAt: '2026-12-01T12:00:00',
                    isDemo: false,
                    syncStatus: 'synced',
                },
            ],
        })

        useWorkspaceStateStore.setState({
            sessions: {
                [wsId]: {
                    period: '12',
                    notes: 'Current server v5 notes',
                    scrollY: 420,
                    lastSaved: '2026-12-01T12:00:00',
                    baseServerVersion: 5,
                    localRevision: 3,
                    dirty: false,
                },
            },
            snapshots: [
                {
                    id: 'snap-v2',
                    workspaceId: wsId,
                    period: '3',
                    notes: 'Historical v2 snapshot notes',
                    scrollY: 95,
                    createdAt: '2026-12-01T09:00:00',
                    serverVersion: 2,
                    reason: 'manual',
                    syncStatus: 'synced',
                },
                {
                    id: 'snap-v1',
                    workspaceId: wsId,
                    period: '6',
                    notes: 'Even older v1 snapshot notes',
                    scrollY: 15,
                    createdAt: '2026-12-01T08:00:00',
                    serverVersion: 1,
                    reason: 'manual',
                    syncStatus: 'synced',
                },
            ],
        })

        const firstResult = useWorkspaceStateStore
            .getState()
            .restoreSnapshot('snap-v2')

        expect(firstResult.ok).toBe(true)
        expect(firstResult.backupSnapshot?.reason).toBe('pre-restore')
        expect(firstResult.backupSnapshot?.notes).toBe('Current server v5 notes')

        let session = useWorkspaceStateStore.getState().sessions[wsId]
        expect(session).toMatchObject({
            period: '3',
            notes: 'Historical v2 snapshot notes',
            scrollY: 95,
            baseServerVersion: 5,
            localRevision: 4,
            dirty: true,
        })

        let queueItems = useSyncQueueStore.getState().items
        expect(queueItems).toHaveLength(1)
        expect(queueItems[0]).toMatchObject({
            type: 'SYNC_STATE',
            workspaceId: wsId,
            baseServerVersion: 5,
            localRevision: 4,
            schemaVersion: 2,
            payload: {
                period: '3',
                notes: 'Historical v2 snapshot notes',
                scrollY: 95,
            },
        })

        // Second consecutive restore deduplicates SYNC_STATE in place with incremented revision
        const secondResult = useWorkspaceStateStore
            .getState()
            .restoreSnapshot('snap-v1')
        expect(secondResult.ok).toBe(true)

        session = useWorkspaceStateStore.getState().sessions[wsId]
        expect(session).toMatchObject({
            period: '6',
            notes: 'Even older v1 snapshot notes',
            scrollY: 15,
            baseServerVersion: 5,
            localRevision: 5,
            dirty: true,
        })

        queueItems = useSyncQueueStore.getState().items
        expect(queueItems).toHaveLength(1)
        expect(queueItems[0]).toMatchObject({
            type: 'SYNC_STATE',
            baseServerVersion: 5,
            localRevision: 5,
            payload: {
                period: '6',
                notes: 'Even older v1 snapshot notes',
                scrollY: 15,
            },
        })
    })

    it('persists offline snapshot restoration before sync and syncs backup before restored state on reconnect', async () => {
        const wsId = 'ws-offline-restore'
        useAuthStore.getState().setSessionFromAuthResponse(ownerAuth)
        useWorkspaceStore.setState({
            workspaces: [
                {
                    id: wsId,
                    name: 'Offline Restore Workspace',
                    description: 'Test',
                    currentServerVersion: 3,
                    schemaVersion: 1,
                    role: 'OWNER',
                    updatedAt: '2026-12-01T12:00:00',
                    isDemo: false,
                    syncStatus: 'synced',
                },
            ],
        })

        useWorkspaceStateStore.setState({
            sessions: {
                [wsId]: {
                    period: '12',
                    notes: 'Current work before restore',
                    scrollY: 300,
                    lastSaved: '2026-12-01T12:00:00',
                    baseServerVersion: 3,
                    localRevision: 2,
                    dirty: false,
                },
            },
            snapshots: [
                {
                    id: 'snap-target-v1',
                    workspaceId: wsId,
                    period: '3',
                    notes: 'Restored v1 content',
                    scrollY: 40,
                    createdAt: '2026-12-01T08:00:00',
                    serverVersion: 1,
                    reason: 'manual',
                    syncStatus: 'synced',
                },
            ],
        })

        // Simulate offline network during restoreSnapshotRemote
        Object.defineProperty(window.navigator, 'onLine', {
            configurable: true,
            value: false,
        })
        fetchMock.mockRejectedValue(new TypeError('Offline'))

        const restoreRes = await useWorkspaceStateStore
            .getState()
            .restoreSnapshotRemote(wsId, 'snap-target-v1', {
                syncPreRestoreBackup: true,
            })

        expect(restoreRes.ok).toBe(true)
        expect(restoreRes.backupSnapshot).toBeDefined()

        const queueOffline = useSyncQueueStore.getState().items
        expect(queueOffline.some((i) => i.type === 'CREATE_SNAPSHOT')).toBe(true)
        expect(queueOffline.some((i) => i.type === 'SYNC_STATE')).toBe(true)

        // Confirm IndexedDB physically persisted restored state & queue items offline
        const db = await openDB('flowback-storage', 1)
        const rawState = await db.get(
            'zustand',
            getScopedStorageKey(STATE_ENGINE_STORAGE_KEY, ownerAuth.user.id)
        )
        const rawQueue = await db.get(
            'zustand',
            getScopedStorageKey(SYNC_QUEUE_STORAGE_KEY, ownerAuth.user.id)
        )
        db.close()
        expect(String(rawState)).toContain('Restored v1 content')
        expect(String(rawQueue)).toContain('SYNC_STATE')
        expect(String(rawQueue)).toContain('CREATE_SNAPSHOT')

        // Reconnect: track call order to verify CREATE_SNAPSHOT syncs before SYNC_STATE
        const callOrder: string[] = []
        Object.defineProperty(window.navigator, 'onLine', {
            configurable: true,
            value: true,
        })

        fetchMock.mockImplementation(async (input) => {
            const url = String(input)
            if (url.includes('/snapshots')) {
                callOrder.push('CREATE_SNAPSHOT')
                return new Response(
                    JSON.stringify({
                        id: restoreRes.backupSnapshot!.id,
                        workspaceId: wsId,
                        serverVersion: 4,
                        schemaVersion: 1,
                        snapshotJson: {
                            period: '12',
                            notes: 'Current work before restore',
                            scrollY: 300,
                        },
                        reason: 'pre-restore',
                        createdByUserId: ownerAuth.user.id,
                        deviceSessionId: ownerAuth.sessionId,
                        createdAt: '2026-12-01T13:00:00',
                    }),
                    { status: 201 }
                )
            }
            if (url.endsWith('/sync')) {
                callOrder.push('SYNC_STATE')
                return new Response(
                    JSON.stringify({
                        syncOperationId: 'sync-op-1',
                        workspaceId: wsId,
                        idempotencyKey: 'idem-1',
                        outcome: 'SUCCESS',
                        responseStatus: 200,
                        baseServerVersion: 4,
                        localRevision: 3,
                        resultingServerVersion: 5,
                        schemaVersion: 1,
                        snapshotId: 'snap-synced-5',
                        snapshot: {
                            id: 'snap-synced-5',
                            workspaceId: wsId,
                            serverVersion: 5,
                            schemaVersion: 1,
                            snapshotJson: {
                                period: '3',
                                notes: 'Restored v1 content',
                                scrollY: 40,
                            },
                            reason: 'sync',
                            createdByUserId: ownerAuth.user.id,
                            deviceSessionId: ownerAuth.sessionId,
                            createdAt: '2026-12-01T13:01:00',
                        },
                        conflict: null,
                        createdAt: '2026-12-01T13:01:00',
                    }),
                    { status: 200 }
                )
            }
            return new Response('{}', { status: 404 })
        })

        await flushSyncQueue(wsId)

        expect(callOrder).toEqual(['CREATE_SNAPSHOT', 'SYNC_STATE'])
        expect(useSyncQueueStore.getState().items).toHaveLength(0)
        expect(useWorkspaceStateStore.getState().sessions[wsId]).toMatchObject({
            notes: 'Restored v1 content',
            baseServerVersion: 5,
            dirty: false,
        })
    })

    it('blocks VIEWER role from all state, snapshot, and workspace write actions directly in stores', async () => {
        const viewerWsId = 'ws-viewer-1'
        useAuthStore.getState().setSessionFromAuthResponse(ownerAuth)
        useWorkspaceStore.setState({
            workspaces: [
                {
                    id: viewerWsId,
                    name: 'Read Only Workspace',
                    description: 'Viewer mode',
                    currentServerVersion: 4,
                    schemaVersion: 1,
                    role: 'VIEWER',
                    updatedAt: '2026-12-01T12:00:00',
                    isDemo: false,
                    syncStatus: 'synced',
                },
            ],
        })

        useWorkspaceStateStore.setState({
            sessions: {
                [viewerWsId]: {
                    period: '6',
                    notes: 'Immutable viewer notes',
                    scrollY: 100,
                    lastSaved: '2026-12-01T12:00:00',
                    baseServerVersion: 4,
                    localRevision: 0,
                    dirty: false,
                },
            },
            snapshots: [
                {
                    id: 'snap-viewer-v2',
                    workspaceId: viewerWsId,
                    period: '3',
                    notes: 'Older snapshot notes',
                    scrollY: 10,
                    createdAt: '2026-12-01T10:00:00',
                    serverVersion: 2,
                    reason: 'manual',
                    syncStatus: 'synced',
                },
            ],
            recoveryCount: 0,
        })

        const store = useWorkspaceStateStore.getState()

        // 1. Direct updateSession blocked
        store.updateSession(viewerWsId, {
            notes: 'Attempted VIEWER edit',
            period: '12',
        })
        expect(
            useWorkspaceStateStore.getState().sessions[viewerWsId]?.notes
        ).toBe('Immutable viewer notes')
        expect(
            useWorkspaceStateStore.getState().sessions[viewerWsId]?.dirty
        ).toBe(false)

        // 2. Direct createSnapshot & createSnapshotRemote blocked
        expect(store.createSnapshot(viewerWsId, 'manual')).toBeNull()
        const createRemoteRes = await store.createSnapshotRemote(
            viewerWsId,
            'manual'
        )
        expect(createRemoteRes.ok).toBe(false)
        expect(createRemoteRes.error).toMatch(/viewer/i)
        expect(useWorkspaceStateStore.getState().snapshots).toHaveLength(1)

        // 3. Direct restoreSnapshot & restoreSnapshotRemote blocked
        const restoreLocalRes = store.restoreSnapshot('snap-viewer-v2')
        expect(restoreLocalRes.ok).toBe(false)
        expect(restoreLocalRes.error).toMatch(/viewer/i)

        const restoreRemoteRes = await store.restoreSnapshotRemote(
            viewerWsId,
            'snap-viewer-v2',
            { syncPreRestoreBackup: true }
        )
        expect(restoreRemoteRes.ok).toBe(false)
        expect(restoreRemoteRes.error).toMatch(/viewer/i)

        expect(
            useWorkspaceStateStore.getState().sessions[viewerWsId]?.notes
        ).toBe('Immutable viewer notes')
        expect(useWorkspaceStateStore.getState().recoveryCount).toBe(0)
        expect(useSyncQueueStore.getState().items).toHaveLength(0)

        // 4. Workspace update/delete blocked for VIEWER
        await expect(
            useWorkspaceStore.getState().updateWorkspaceRemote(viewerWsId, {
                name: 'Hacked Name',
            })
        ).rejects.toThrow(/viewer/i)
        await expect(
            useWorkspaceStore.getState().deleteWorkspaceRemote(viewerWsId)
        ).rejects.toThrow(/owner/i)
        expect(fetchMock).not.toHaveBeenCalled()
    })

    it('preserves conflict detection baseServerVersion when a concurrent server version advanced past local baseServerVersion', async () => {
        const wsId = 'ws-conflict-preserve'
        useAuthStore.getState().setSessionFromAuthResponse(ownerAuth)
        useWorkspaceStore.setState({
            workspaces: [
                {
                    id: wsId,
                    name: 'Collaborative Workspace',
                    description: 'Test',
                    currentServerVersion: 4,
                    schemaVersion: 1,
                    role: 'OWNER',
                    updatedAt: '2026-12-01T12:00:00',
                    isDemo: false,
                    syncStatus: 'synced',
                },
            ],
        })

        useWorkspaceStateStore.setState({
            sessions: {
                [wsId]: {
                    period: '6',
                    notes: 'Device A local draft',
                    scrollY: 50,
                    lastSaved: '2026-12-01T12:00:00',
                    baseServerVersion: 4,
                    localRevision: 1,
                    dirty: false,
                },
            },
            snapshots: [
                {
                    id: 'snap-older-1',
                    workspaceId: wsId,
                    period: '3',
                    notes: 'Old v1 notes',
                    scrollY: 0,
                    createdAt: '2026-12-01T08:00:00',
                    serverVersion: 1,
                    reason: 'manual',
                    syncStatus: 'synced',
                },
            ],
        })

        // Collaborator B already pushed v5 on server, so backup snapshot receives serverVersion=6 (> 4+1)
        fetchMock.mockImplementation(async (input) => {
            const url = String(input)
            if (url.includes('/snapshots')) {
                return new Response(
                    JSON.stringify({
                        id: 'backup-server-6',
                        workspaceId: wsId,
                        serverVersion: 6,
                        schemaVersion: 1,
                        snapshotJson: {
                            period: '6',
                            notes: 'Device A local draft',
                            scrollY: 50,
                        },
                        reason: 'pre-restore',
                        createdByUserId: ownerAuth.user.id,
                        deviceSessionId: ownerAuth.sessionId,
                        createdAt: '2026-12-01T13:00:00',
                    }),
                    { status: 201 }
                )
            }
            return new Response('{}', { status: 404 })
        })

        await useWorkspaceStateStore
            .getState()
            .restoreSnapshotRemote(wsId, 'snap-older-1', {
                syncPreRestoreBackup: true,
            })

        // baseServerVersion MUST stay at 4 (not jump to 6) so next /sync detects Collaborator B's v5 conflict
        expect(
            useWorkspaceStateStore.getState().sessions[wsId]?.baseServerVersion
        ).toBe(4)
        expect(
            useSyncQueueStore.getState().items.find(
                (i) => i.type === 'SYNC_STATE'
            )?.baseServerVersion
        ).toBe(4)
    })

    it('refreshes clean saved sessions from cross-device updates while protecting dirty or pending local changes', async () => {
        const cleanWsId = 'ws-cross-device-clean'
        const dirtyWsId = 'ws-cross-device-dirty'
        const typingWsId = 'ws-cross-device-typing'

        useAuthStore.getState().setSessionFromAuthResponse(ownerAuth)
        useWorkspaceStore.setState({
            workspaces: [
                {
                    id: cleanWsId,
                    name: 'Clean WS',
                    description: 'Clean',
                    currentServerVersion: 2,
                    schemaVersion: 1,
                    role: 'OWNER',
                    updatedAt: '2026-12-01T10:00:00',
                    isDemo: false,
                    syncStatus: 'synced',
                },
                {
                    id: dirtyWsId,
                    name: 'Dirty WS',
                    description: 'Dirty',
                    currentServerVersion: 2,
                    schemaVersion: 1,
                    role: 'OWNER',
                    updatedAt: '2026-12-01T10:00:00',
                    isDemo: false,
                    syncStatus: 'synced',
                },
                {
                    id: typingWsId,
                    name: 'Typing WS',
                    description: 'Typing',
                    currentServerVersion: 2,
                    schemaVersion: 1,
                    role: 'OWNER',
                    updatedAt: '2026-12-01T10:00:00',
                    isDemo: false,
                    syncStatus: 'synced',
                },
            ],
        })

        useWorkspaceStateStore.setState({
            sessions: {
                [cleanWsId]: {
                    period: '6',
                    notes: 'Device A old clean notes',
                    scrollY: 100,
                    lastSaved: '2026-12-01T10:00:00',
                    baseServerVersion: 2,
                    localRevision: 4,
                    dirty: false,
                },
                [dirtyWsId]: {
                    period: '3',
                    notes: 'Unsaved local draft on Device A',
                    scrollY: 220,
                    lastSaved: '2026-12-01T10:05:00',
                    baseServerVersion: 2,
                    localRevision: 5,
                    dirty: true,
                },
                [typingWsId]: {
                    period: '6',
                    notes: 'Pre-typing v2 notes',
                    scrollY: 50,
                    lastSaved: '2026-12-01T10:00:00',
                    baseServerVersion: 2,
                    localRevision: 1,
                    dirty: false,
                },
            },
            pendingEditorWorkspaces: {
                [typingWsId]: true,
            },
        })

        fetchMock.mockImplementation(async (input) => {
            const url = String(input)
            for (const wsId of [cleanWsId, dirtyWsId, typingWsId]) {
                if (url.includes(`/v1/workspaces/${wsId}/snapshots`)) {
                    return new Response(
                        JSON.stringify({
                            content: [
                                {
                                    id: `snap-v3-${wsId}`,
                                    workspaceId: wsId,
                                    serverVersion: 3,
                                    schemaVersion: 1,
                                    snapshotJson: {
                                        period: '12',
                                        notes: `Device B v3 notes for ${wsId}`,
                                        scrollY: 480,
                                    },
                                    reason: 'sync',
                                    createdByUserId: ownerAuth.user.id,
                                    deviceSessionId: 'device-b-session',
                                    createdAt: '2026-12-01T12:00:00',
                                },
                            ],
                            page: 0,
                            size: 20,
                            totalElements: 1,
                            totalPages: 1,
                        }),
                        { status: 200 }
                    )
                }
            }
            return new Response('{}', { status: 404 })
        })

        await useWorkspaceStateStore.getState().fetchSnapshotsRemote(cleanWsId)
        await useWorkspaceStateStore.getState().fetchSnapshotsRemote(dirtyWsId)
        await useWorkspaceStateStore.getState().fetchSnapshotsRemote(typingWsId)

        // Clean saved session refreshes from Device B's v3 update
        expect(
            useWorkspaceStateStore.getState().sessions[cleanWsId]
        ).toMatchObject({
            period: '12',
            notes: `Device B v3 notes for ${cleanWsId}`,
            scrollY: 480,
            lastSaved: '2026-12-01T12:00:00',
            baseServerVersion: 3,
            dirty: false,
        })

        // Dirty session preserves local edits AND baseServerVersion=2 for conflict detection
        expect(
            useWorkspaceStateStore.getState().sessions[dirtyWsId]
        ).toMatchObject({
            period: '3',
            notes: 'Unsaved local draft on Device A',
            scrollY: 220,
            baseServerVersion: 2,
            localRevision: 5,
            dirty: true,
        })

        // Un-debounced typing session also keeps baseServerVersion=2 and old notes untouched
        expect(
            useWorkspaceStateStore.getState().sessions[typingWsId]
        ).toMatchObject({
            notes: 'Pre-typing v2 notes',
            baseServerVersion: 2,
            dirty: false,
        })
    })

    it('ignores stale out-of-order fetchSnapshotsRemote responses and never regresses newer state', async () => {
        const wsId = 'ws-stale-snapshot-fetch'
        useAuthStore.getState().setSessionFromAuthResponse(ownerAuth)
        useWorkspaceStore.setState({
            workspaces: [
                {
                    id: wsId,
                    name: 'Stale Guard WS',
                    description: 'Test',
                    currentServerVersion: 2,
                    schemaVersion: 1,
                    role: 'OWNER',
                    updatedAt: '2026-12-01T10:00:00',
                    isDemo: false,
                    syncStatus: 'synced',
                },
            ],
        })
        useWorkspaceStateStore.setState({
            sessions: {
                [wsId]: {
                    period: '6',
                    notes: 'Initial v2 notes',
                    scrollY: 0,
                    lastSaved: '2026-12-01T10:00:00',
                    baseServerVersion: 2,
                    localRevision: 1,
                    dirty: false,
                },
            },
        })

        let resolveSlowFirst!: (res: Response) => void
        let callIndex = 0
        fetchMock.mockImplementation(() => {
            callIndex += 1
            if (callIndex === 1) {
                return new Promise<Response>((resolve) => {
                    resolveSlowFirst = resolve
                })
            }
            return Promise.resolve(
                new Response(
                    JSON.stringify({
                        content: [
                            {
                                id: 'snap-v4-fresh',
                                workspaceId: wsId,
                                serverVersion: 4,
                                schemaVersion: 1,
                                snapshotJson: {
                                    period: '12',
                                    notes: 'Fresh v4 notes',
                                    scrollY: 310,
                                },
                                reason: 'sync',
                                createdByUserId: ownerAuth.user.id,
                                deviceSessionId: ownerAuth.sessionId,
                                createdAt: '2026-12-01T12:00:00',
                            },
                        ],
                        page: 0,
                        size: 20,
                        totalElements: 1,
                        totalPages: 1,
                    }),
                    { status: 200 }
                )
            )
        })

        const slowReq = useWorkspaceStateStore
            .getState()
            .fetchSnapshotsRemote(wsId, 0)
        await vi.waitFor(() => {
            expect(resolveSlowFirst).toBeTypeOf('function')
        })

        // Newer request completes first at v4
        await useWorkspaceStateStore.getState().fetchSnapshotsRemote(wsId, 0)
        expect(
            useWorkspaceStateStore.getState().sessions[wsId]?.notes
        ).toBe('Fresh v4 notes')
        expect(
            useWorkspaceStateStore.getState().sessions[wsId]?.baseServerVersion
        ).toBe(4)

        // Slow earlier response arrives with stale v2
        resolveSlowFirst(
            new Response(
                JSON.stringify({
                    content: [
                        {
                            id: 'snap-v2-stale',
                            workspaceId: wsId,
                            serverVersion: 2,
                            schemaVersion: 1,
                            snapshotJson: {
                                period: '3',
                                notes: 'Stale v2 notes',
                                scrollY: 10,
                            },
                            reason: 'sync',
                            createdByUserId: ownerAuth.user.id,
                            deviceSessionId: ownerAuth.sessionId,
                            createdAt: '2026-12-01T09:00:00',
                        },
                    ],
                    page: 0,
                    size: 20,
                    totalElements: 1,
                    totalPages: 1,
                }),
                { status: 200 }
            )
        )
        await slowReq

        expect(
            useWorkspaceStateStore.getState().sessions[wsId]?.notes
        ).toBe('Fresh v4 notes')
        expect(
            useWorkspaceStateStore.getState().sessions[wsId]?.baseServerVersion
        ).toBe(4)
        expect(
            useWorkspaceStateStore
                .getState()
                .snapshots.some((s) => s.id === 'snap-v4-fresh')
        ).toBe(true)
        expect(
            useWorkspaceStateStore
                .getState()
                .snapshots.some((s) => s.id === 'snap-v2-stale')
        ).toBe(false)
    })

    it('paginates snapshots across pages, preserves existing items, and deduplicates overlapping entries', async () => {
        const wsId = 'ws-snapshot-pagination'
        useAuthStore.getState().setSessionFromAuthResponse(ownerAuth)
        useWorkspaceStore.setState({
            workspaces: [
                {
                    id: wsId,
                    name: 'Paginated Snapshots WS',
                    description: 'Test',
                    currentServerVersion: 3,
                    schemaVersion: 1,
                    role: 'OWNER',
                    updatedAt: '2026-12-01T12:00:00',
                    isDemo: false,
                    syncStatus: 'synced',
                },
            ],
        })

        // Include one unsynced local snapshot that must survive pagination
        useWorkspaceStateStore.setState({
            snapshots: [
                {
                    id: 'snap-local-pending',
                    workspaceId: wsId,
                    period: '6',
                    notes: 'Local pending backup',
                    scrollY: 0,
                    createdAt: '2026-12-01T13:00:00',
                    reason: 'manual',
                    syncStatus: 'pending',
                },
            ],
        })

        fetchMock.mockImplementation(async (input) => {
            const url = String(input)
            if (url.includes('page=0')) {
                return new Response(
                    JSON.stringify({
                        content: [
                            {
                                id: 'snap-v3',
                                workspaceId: wsId,
                                serverVersion: 3,
                                schemaVersion: 1,
                                snapshotJson: {
                                    period: '12',
                                    notes: 'Version 3 notes',
                                    scrollY: 200,
                                },
                                reason: 'manual',
                                createdByUserId: ownerAuth.user.id,
                                deviceSessionId: ownerAuth.sessionId,
                                createdAt: '2026-12-01T12:00:00',
                            },
                            {
                                id: 'snap-v2',
                                workspaceId: wsId,
                                serverVersion: 2,
                                schemaVersion: 1,
                                snapshotJson: {
                                    period: '6',
                                    notes: 'Version 2 notes',
                                    scrollY: 100,
                                },
                                reason: 'manual',
                                createdByUserId: ownerAuth.user.id,
                                deviceSessionId: ownerAuth.sessionId,
                                createdAt: '2026-12-01T11:00:00',
                            },
                        ],
                        page: 0,
                        size: 2,
                        totalElements: 3,
                        totalPages: 2,
                    }),
                    { status: 200 }
                )
            }
            if (url.includes('page=1')) {
                // Intentionally overlap snap-v2 to verify duplicate prevention
                return new Response(
                    JSON.stringify({
                        content: [
                            {
                                id: 'snap-v2',
                                workspaceId: wsId,
                                serverVersion: 2,
                                schemaVersion: 1,
                                snapshotJson: {
                                    period: '6',
                                    notes: 'Version 2 notes refreshed',
                                    scrollY: 100,
                                },
                                reason: 'manual',
                                createdByUserId: ownerAuth.user.id,
                                deviceSessionId: ownerAuth.sessionId,
                                createdAt: '2026-12-01T11:00:00',
                            },
                            {
                                id: 'snap-v1',
                                workspaceId: wsId,
                                serverVersion: 1,
                                schemaVersion: 1,
                                snapshotJson: {
                                    period: '3',
                                    notes: 'Version 1 notes',
                                    scrollY: 20,
                                },
                                reason: 'manual',
                                createdByUserId: ownerAuth.user.id,
                                deviceSessionId: ownerAuth.sessionId,
                                createdAt: '2026-12-01T10:00:00',
                            },
                        ],
                        page: 1,
                        size: 2,
                        totalElements: 3,
                        totalPages: 2,
                    }),
                    { status: 200 }
                )
            }
            return new Response('{}', { status: 404 })
        })

        await useWorkspaceStateStore.getState().fetchSnapshotsRemote(wsId, 0, 2)
        expect(
            useWorkspaceStateStore.getState().snapshots.map((s) => s.id)
        ).toEqual(['snap-v3', 'snap-v2', 'snap-local-pending'])
        expect(
            useWorkspaceStateStore.getState().snapshotPaginationByWorkspace[wsId]
        ).toEqual({
            page: 0,
            size: 2,
            totalElements: 3,
            totalPages: 2,
        })

        await useWorkspaceStateStore.getState().fetchSnapshotsRemote(wsId, 1, 2)

        const allIds = useWorkspaceStateStore
            .getState()
            .snapshots.map((s) => s.id)
        expect(allIds).toEqual([
            'snap-v3',
            'snap-v2',
            'snap-v1',
            'snap-local-pending',
        ])
        expect(new Set(allIds).size).toBe(4)
        // Session remains synced to latest v3, NOT regressed to page 1's v2
        expect(
            useWorkspaceStateStore.getState().sessions[wsId]?.notes
        ).toBe('Version 3 notes')
        expect(
            useWorkspaceStateStore.getState().sessions[wsId]?.baseServerVersion
        ).toBe(3)
    })

    it('falls back safely to cached snapshots during offline version lookup and distinguishes server vs cache results', async () => {
        const wsId = 'ws-offline-lookup'
        useAuthStore.getState().setSessionFromAuthResponse(ownerAuth)
        useWorkspaceStateStore.setState({
            snapshots: [
                {
                    id: 'snap-cached-v2',
                    workspaceId: wsId,
                    period: '6',
                    notes: 'Cached v2 snapshot offline',
                    scrollY: 140,
                    createdAt: '2026-12-01T10:00:00',
                    serverVersion: 2,
                    reason: 'manual',
                    syncStatus: 'synced',
                },
            ],
        })

        // 1. Online lookup succeeds -> source: 'server'
        fetchMock.mockResolvedValueOnce(
            new Response(
                JSON.stringify({
                    id: 'snap-live-v4',
                    workspaceId: wsId,
                    serverVersion: 4,
                    schemaVersion: 1,
                    snapshotJson: {
                        period: '12',
                        notes: 'Live server v4 notes',
                        scrollY: 500,
                    },
                    reason: 'manual',
                    createdByUserId: ownerAuth.user.id,
                    deviceSessionId: ownerAuth.sessionId,
                    createdAt: '2026-12-01T14:00:00',
                }),
                { status: 200 }
            )
        )

        const serverRes = await useWorkspaceStateStore
            .getState()
            .lookupSnapshotByVersion(wsId, 4)
        expect(serverRes.source).toBe('server')
        expect(serverRes.snapshot.notes).toBe('Live server v4 notes')

        // 2. Network failure while online -> falls back to local cache for v2
        fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'))
        const fallbackRes = await useWorkspaceStateStore
            .getState()
            .lookupSnapshotByVersion(wsId, 2)
        expect(fallbackRes.source).toBe('cache')
        expect(fallbackRes.snapshot.notes).toBe('Cached v2 snapshot offline')

        // 3. Explicit navigator.onLine = false -> hits cache directly for v2 without failing
        Object.defineProperty(window.navigator, 'onLine', {
            configurable: true,
            value: false,
        })
        fetchMock.mockClear()
        const offlineCached = await useWorkspaceStateStore
            .getState()
            .lookupSnapshotByVersion(wsId, 2)
        expect(fetchMock).not.toHaveBeenCalled()
        expect(offlineCached.source).toBe('cache')

        // 4. Uncached version offline -> throws clear offline error
        await expect(
            useWorkspaceStateStore.getState().lookupSnapshotByVersion(wsId, 99)
        ).rejects.toThrow(/offline.*not cached/i)
    })

    it('paginates recovery event history, deduplicates repeated IDs, and ignores stale fetches', async () => {
        const wsId = 'ws-recovery-events-pagination'
        useAuthStore.getState().setSessionFromAuthResponse(ownerAuth)

        fetchMock.mockImplementation(async (input) => {
            const url = String(input)
            if (url.includes('page=0')) {
                return new Response(
                    JSON.stringify({
                        content: [
                            {
                                id: 'evt-3',
                                workspaceId: wsId,
                                actorUserId: ownerAuth.user.id,
                                deviceSessionId: ownerAuth.sessionId,
                                eventType: 'CONFLICT_RESOLVED',
                                sourceSnapshotId: 'snap-2',
                                targetSnapshotId: 'snap-3',
                                detailsJson: {
                                    strategy: 'MERGE',
                                    previousServerVersion: 2,
                                    resolvedServerVersion: 3,
                                },
                                createdAt: '2026-12-01T14:00:00',
                            },
                            {
                                id: 'evt-2',
                                workspaceId: wsId,
                                actorUserId: ownerAuth.user.id,
                                deviceSessionId: ownerAuth.sessionId,
                                eventType: 'SYNC_CONFLICT',
                                sourceSnapshotId: null,
                                targetSnapshotId: 'snap-2',
                                detailsJson: {
                                    baseServerVersion: 1,
                                    serverVersion: 2,
                                    localRevision: 2,
                                },
                                createdAt: '2026-12-01T13:00:00',
                            },
                        ],
                        page: 0,
                        size: 2,
                        totalElements: 3,
                        totalPages: 2,
                    }),
                    { status: 200 }
                )
            }
            if (url.includes('page=1')) {
                // Intentionally overlap evt-2 to verify deduplication
                return new Response(
                    JSON.stringify({
                        content: [
                            {
                                id: 'evt-2',
                                workspaceId: wsId,
                                actorUserId: ownerAuth.user.id,
                                deviceSessionId: ownerAuth.sessionId,
                                eventType: 'SYNC_CONFLICT',
                                sourceSnapshotId: null,
                                targetSnapshotId: 'snap-2',
                                detailsJson: {
                                    baseServerVersion: 1,
                                    serverVersion: 2,
                                    localRevision: 2,
                                },
                                createdAt: '2026-12-01T13:00:00',
                            },
                            {
                                id: 'evt-1',
                                workspaceId: wsId,
                                actorUserId: ownerAuth.user.id,
                                deviceSessionId: ownerAuth.sessionId,
                                eventType: 'SYNC_SUCCESS',
                                sourceSnapshotId: null,
                                targetSnapshotId: 'snap-1',
                                detailsJson: {
                                    baseServerVersion: 0,
                                    resultingServerVersion: 1,
                                    localRevision: 1,
                                },
                                createdAt: '2026-12-01T12:00:00',
                            },
                        ],
                        page: 1,
                        size: 2,
                        totalElements: 3,
                        totalPages: 2,
                    }),
                    { status: 200 }
                )
            }
            return new Response('{}', { status: 404 })
        })

        await useWorkspaceStateStore
            .getState()
            .fetchRecoveryEventsRemote(wsId, 0, 2)
        expect(
            useWorkspaceStateStore
                .getState()
                .recoveryEventsByWorkspace[wsId]?.map((e) => e.id)
        ).toEqual(['evt-3', 'evt-2'])

        await useWorkspaceStateStore
            .getState()
            .fetchRecoveryEventsRemote(wsId, 1, 2)
        expect(
            useWorkspaceStateStore
                .getState()
                .recoveryEventsByWorkspace[wsId]?.map((e) => e.id)
        ).toEqual(['evt-3', 'evt-2', 'evt-1'])
        expect(
            useWorkspaceStateStore.getState()
                .recoveryEventPaginationByWorkspace[wsId]
        ).toEqual({
            page: 1,
            size: 2,
            totalElements: 3,
            totalPages: 2,
        })
    })

    it('does not mask concurrent server changes in applySnapshotSynced when session matches synced manual snapshot', () => {
        const wsId = 'ws-snapshot-concurrent-mask'
        useAuthStore.getState().setSessionFromAuthResponse(ownerAuth)
        useWorkspaceStore.setState({
            workspaces: [
                {
                    id: wsId,
                    name: 'Snapshot Concurrent WS',
                    description: 'Test',
                    currentServerVersion: 4,
                    schemaVersion: 1,
                    role: 'OWNER',
                    updatedAt: '2026-12-01T12:00:00',
                    isDemo: false,
                    syncStatus: 'synced',
                },
            ],
        })

        useWorkspaceStateStore.setState({
            sessions: {
                [wsId]: {
                    period: '6',
                    notes: 'Offline edit A',
                    scrollY: 75,
                    lastSaved: '2026-12-01T12:05:00',
                    baseServerVersion: 4,
                    localRevision: 2,
                    dirty: true,
                },
            },
            snapshots: [
                {
                    id: 'temp-manual-snap',
                    workspaceId: wsId,
                    period: '6',
                    notes: 'Offline edit A',
                    scrollY: 75,
                    createdAt: '2026-12-01T12:06:00',
                    reason: 'manual',
                    syncStatus: 'pending',
                },
            ],
        })

        useSyncQueueStore.getState().enqueueStateSync(wsId, {
            baseServerVersion: 4,
            localRevision: 2,
            schemaVersion: 1,
            payload: {
                period: '6',
                notes: 'Offline edit A',
                scrollY: 75,
            },
        })

        // Another client pushed v5 concurrently, so manual snapshot receives serverVersion=6 (> 4 + 1)
        useWorkspaceStateStore
            .getState()
            .applySnapshotSynced(wsId, 'temp-manual-snap', {
                id: 'server-manual-snap-6',
                workspaceId: wsId,
                serverVersion: 6,
                schemaVersion: 1,
                snapshotJson: {
                    period: '6',
                    notes: 'Offline edit A',
                    scrollY: 75,
                },
                reason: 'manual',
                createdByUserId: ownerAuth.user.id,
                deviceSessionId: ownerAuth.sessionId,
                createdAt: '2026-12-01T12:10:00',
            })

        // Must preserve baseServerVersion=4, dirty=true, and queued SYNC_STATE so conflict detection still fires
        expect(
            useWorkspaceStateStore.getState().sessions[wsId]
        ).toMatchObject({
            baseServerVersion: 4,
            dirty: true,
        })
        expect(
            useSyncQueueStore
                .getState()
                .items.find(
                    (item) =>
                        item.workspaceId === wsId && item.type === 'SYNC_STATE'
                )
        ).toMatchObject({
            baseServerVersion: 4,
            status: 'pending',
        })
    })

    it('preserves v1 snapshots cleanly while capturing, snapshotting, restoring, and rehydrating v2 operational state', async () => {
        const wsId = 'ws-v2-operational'
        useWorkspaceStore.setState({
            workspaces: [
                {
                    id: wsId,
                    name: 'Operational Workspace',
                    description: 'Test',
                    dashboardId: 'sales-analytics',
                    clientSlug: 'op-ws',
                    currentServerVersion: 2,
                    schemaVersion: 1,
                    role: 'OWNER',
                    createdAt: '2026-12-01T10:00:00',
                    updatedAt: '2026-12-01T10:00:00',
                    syncStatus: 'synced',
                },
            ],
        })

        // 1. Legacy v1 snapshot response maps without upgrading schemaVersion to 2
        const v1Mapped = mapSnapshotResponse({
            id: 'snap-v1-compat',
            workspaceId: wsId,
            serverVersion: 1,
            schemaVersion: 1,
            snapshotJson: {
                period: '3',
                notes: 'Legacy v1 notes',
                scrollY: 95,
            },
            reason: 'manual',
            createdByUserId: ownerAuth.user.id,
            deviceSessionId: ownerAuth.sessionId,
            createdAt: '2026-12-01T10:05:00',
        })
        expect(v1Mapped.schemaVersion).toBe(1)
        expect(v1Mapped.workflowStage).toBeUndefined()
        expect(buildSnapshotPayload(v1Mapped)).toEqual({
            period: '3',
            notes: 'Legacy v1 notes',
            scrollY: 95,
        })
        expect(resolvePayloadSchemaVersion(v1Mapped, 1)).toBe(1)

        // 2. Capture full v2 operational state in session
        useWorkspaceStateStore.getState().updateSession(wsId, {
            period: '12',
            notes: 'Drafting Q4 forecast',
            scrollY: 240,
            workflowStage: 'review',
            selectedComponents: {
                chartMetric: 'orders',
                selectedRegion: 'North',
                activeSection: 'analytics',
            },
            calculations: {
                growthAdjustmentPct: 15,
                targetMarginPct: 28,
                projectedRevenue: 750000,
                estimatedMargin: 210000,
            },
            uiPosition: {
                scrollY: 240,
                notesSelectionStart: 9,
                notesSelectionEnd: 20,
            },
            pendingAction: {
                type: 'workspace_edit',
                targetId: wsId,
                label: 'Reviewing North orders before sign-off',
            },
        })

        const sessionV2 = useWorkspaceStateStore.getState().sessions[wsId]
        expect(sessionV2).toMatchObject({
            period: '12',
            notes: 'Drafting Q4 forecast',
            scrollY: 240,
            schemaVersion: 2,
            workflowStage: 'review',
            selectedComponents: {
                chartMetric: 'orders',
                selectedRegion: 'North',
                activeSection: 'analytics',
            },
            calculations: {
                growthAdjustmentPct: 15,
                targetMarginPct: 28,
                projectedRevenue: 750000,
                estimatedMargin: 210000,
            },
            uiPosition: {
                scrollY: 240,
                notesSelectionStart: 9,
                notesSelectionEnd: 20,
            },
            pendingAction: {
                type: 'workspace_edit',
                targetId: wsId,
                label: 'Reviewing North orders before sign-off',
            },
        })

        // Manual snapshot preserves full v2 state
        const snapV2 = useWorkspaceStateStore
            .getState()
            .createSnapshot(wsId, 'manual')
        expect(snapV2).not.toBeNull()
        expect(snapV2?.schemaVersion).toBe(2)
        expect(snapV2?.workflowStage).toBe('review')
        expect(snapV2?.selectedComponents).toEqual({
            chartMetric: 'orders',
            selectedRegion: 'North',
            activeSection: 'analytics',
        })

        // Mutate session, then restore snapV2 -> creates v2 pre-restore backup and restores v2 fields
        useWorkspaceStateStore.getState().updateSession(wsId, {
            notes: 'Later edited draft',
            workflowStage: 'ready',
            selectedComponents: { chartMetric: 'revenue', selectedRegion: 'West' },
            calculations: { growthAdjustmentPct: 5, targetMarginPct: 20 },
        })
        const restoreRes = useWorkspaceStateStore
            .getState()
            .restoreSnapshot(snapV2!.id)
        expect(restoreRes.ok).toBe(true)
        expect(restoreRes.backupSnapshot?.workflowStage).toBe('ready')
        expect(restoreRes.backupSnapshot?.schemaVersion).toBe(2)
        expect(useWorkspaceStateStore.getState().sessions[wsId]).toMatchObject({
            notes: 'Drafting Q4 forecast',
            workflowStage: 'review',
            selectedComponents: {
                chartMetric: 'orders',
                selectedRegion: 'North',
                activeSection: 'analytics',
            },
            calculations: {
                growthAdjustmentPct: 15,
                targetMarginPct: 28,
                projectedRevenue: 750000,
                estimatedMargin: 210000,
            },
        })

        // Persists across IndexedDB rehydrate
        await flushPendingStorageOperations()
        runWithPersistenceSuppressed(() => {
            useWorkspaceStateStore.setState({ sessions: {}, snapshots: [] })
        })
        await useWorkspaceStateStore.persist.rehydrate()
        expect(useWorkspaceStateStore.getState().sessions[wsId]).toMatchObject({
            workflowStage: 'review',
            calculations: { growthAdjustmentPct: 15, targetMarginPct: 28 },
        })

        // Restoring a v1 snapshot resets v2 operational fields cleanly without upgrading v1
        useWorkspaceStateStore.setState((state) => ({
            snapshots: [v1Mapped, ...state.snapshots],
        }))
        const restoreV1 = useWorkspaceStateStore
            .getState()
            .restoreSnapshot(v1Mapped.id)
        expect(restoreV1.ok).toBe(true)
        const sessionAfterV1 = useWorkspaceStateStore.getState().sessions[wsId]
        expect(sessionAfterV1?.notes).toBe('Legacy v1 notes')
        expect(sessionAfterV1?.workflowStage).toBeUndefined()
        expect(sessionAfterV1?.schemaVersion).toBeUndefined()
    })

    it('persists mergeDrafts across refreshes, retries, and session updates, clearing only on resolution or workspace deletion', async () => {
        const wsId = 'ws-merge-drafts'
        const wsOtherId = 'ws-merge-other'
        const conflictA = 'conflict-a-1'
        const conflictOther = 'conflict-other-1'

        useAuthStore.getState().setSessionFromAuthResponse(ownerAuth)
        useWorkspaceStore.setState({
            workspaces: [
                {
                    id: wsId,
                    name: 'Workspace A',
                    description: 'Test',
                    dashboardId: 'sales-analytics',
                    clientSlug: 'ws-a',
                    currentServerVersion: 3,
                    schemaVersion: 2,
                    role: 'OWNER',
                    createdAt: '2026-12-01T10:00:00',
                    updatedAt: '2026-12-01T10:00:00',
                    syncStatus: 'synced',
                },
                {
                    id: wsOtherId,
                    name: 'Workspace B',
                    description: 'Test',
                    dashboardId: 'sales-analytics',
                    clientSlug: 'ws-b',
                    currentServerVersion: 2,
                    schemaVersion: 1,
                    role: 'OWNER',
                    createdAt: '2026-12-01T10:00:00',
                    updatedAt: '2026-12-01T10:00:00',
                    syncStatus: 'synced',
                },
            ],
        })

        useWorkspaceStateStore.getState().setMergeDraft(conflictA, {
            workspaceId: wsId,
            notes: 'In-progress merged analysis notes',
            workflowStage: 'review',
            selectedComponents: { chartMetric: 'orders', selectedRegion: 'East' },
            calculations: { growthAdjustmentPct: 12, targetMarginPct: 26 },
        })
        useWorkspaceStateStore.getState().setMergeDraft(conflictOther, {
            workspaceId: wsOtherId,
            notes: 'Unrelated workspace merge draft',
        })

        // Persists across IndexedDB rehydrate
        await flushPendingStorageOperations()
        runWithPersistenceSuppressed(() => {
            useWorkspaceStateStore.setState({ mergeDrafts: {} })
        })
        await useWorkspaceStateStore.persist.rehydrate()
        expect(
            useWorkspaceStateStore.getState().mergeDrafts[conflictA]
        ).toMatchObject({
            workspaceId: wsId,
            notes: 'In-progress merged analysis notes',
            workflowStage: 'review',
        })

        // Ordinary session edits & failed/empty remote refreshes must NOT clear mergeDrafts
        useWorkspaceStateStore
            .getState()
            .updateSession(wsOtherId, { notes: 'Unrelated edit' })
        vi.stubGlobal(
            'fetch',
            vi.fn(async () => new Response(JSON.stringify({ content: [], page: 0, size: 20, totalElements: 0, totalPages: 0 }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
        )
        await useWorkspaceStateStore.getState().fetchSnapshotsRemote(wsId, 0)
        expect(
            useWorkspaceStateStore.getState().mergeDrafts[conflictA]?.notes
        ).toBe('In-progress merged analysis notes')

        // Resolving conflictA clears conflictA's mergeDraft while keeping conflictOther intact
        useWorkspaceStateStore.getState().applyResolvedConflictState(
            wsId,
            {
                period: '12',
                notes: 'Resolved merged notes',
                scrollY: 140,
                workflowStage: 'ready',
            },
            4,
            null,
            conflictA
        )
        expect(
            useWorkspaceStateStore.getState().mergeDrafts[conflictA]
        ).toBeUndefined()
        expect(
            useWorkspaceStateStore.getState().mergeDrafts[conflictOther]?.notes
        ).toBe('Unrelated workspace merge draft')

        // Removing workspace B clears conflictOther's mergeDraft
        useWorkspaceStateStore.getState().removeWorkspaceState(wsOtherId)
        expect(
            useWorkspaceStateStore.getState().mergeDrafts[conflictOther]
        ).toBeUndefined()
    })

    it('protects v2 operational session state from stale v1 snapshots and refreshes stale queued SYNC_STATE payloads', async () => {
        const wsId = 'ws-v2-protection'
        useAuthStore.getState().setSessionFromAuthResponse(ownerAuth)
        useWorkspaceStore.setState({
            workspaces: [
                {
                    id: wsId,
                    name: 'V2 Protection WS',
                    description: 'business-analyst · Server v64',
                    dashboardId: 'business-analyst',
                    currentServerVersion: 64,
                    schemaVersion: 2,
                    role: 'OWNER',
                    updatedAt: '2026-12-06T12:29:18',
                    isDemo: false,
                    syncStatus: 'synced',
                },
            ],
        })

        // Clean v2 session at v64
        useWorkspaceStateStore.setState({
            sessions: {
                [wsId]: {
                    period: '6',
                    notes: 'Preserved v2 notes',
                    scrollY: 120,
                    lastSaved: '2026-12-06T12:29:18',
                    baseServerVersion: 64,
                    localRevision: 5,
                    schemaVersion: 2,
                    workflowStage: 'review',
                    selectedComponents: {
                        chartMetric: 'orders',
                        selectedRegion: 'North',
                    },
                    calculations: {
                        growthAdjustmentPct: 14,
                        targetMarginPct: 26,
                        projectedRevenue: 548340,
                        estimatedMargin: 142568,
                    },
                    dirty: false,
                },
            },
        })

        // Another client wrote a v1-only snapshot at v65 -> fetchSnapshotsRemote must NOT wipe v2 fields
        vi.stubGlobal(
            'fetch',
            vi.fn(async () =>
                new Response(
                    JSON.stringify({
                        content: [
                            {
                                id: 'snap-v65-v1',
                                workspaceId: wsId,
                                serverVersion: 65,
                                schemaVersion: 1,
                                snapshotJson: {
                                    period: '6',
                                    notes: 'Stale v1 scroll-only notes',
                                    scrollY: 0,
                                },
                                reason: 'sync',
                                createdByUserId: ownerAuth.user.id,
                                deviceSessionId: 'other-session',
                                createdAt: '2026-12-06T12:57:15',
                            },
                        ],
                        page: 0,
                        size: 20,
                        totalElements: 1,
                        totalPages: 1,
                    }),
                    { status: 200, headers: { 'Content-Type': 'application/json' } }
                )
            )
        )

        await useWorkspaceStateStore.getState().fetchSnapshotsRemote(wsId, 0)

        expect(useWorkspaceStateStore.getState().sessions[wsId]).toMatchObject({
            notes: 'Preserved v2 notes',
            schemaVersion: 2,
            workflowStage: 'review',
            selectedComponents: {
                chartMetric: 'orders',
                selectedRegion: 'North',
            },
            calculations: {
                growthAdjustmentPct: 14,
                targetMarginPct: 26,
            },
        })

        // If a stale v1 SYNC_STATE item with lower localRevision sits in the queue while session has newer dirty v2 state,
        // flushSyncQueue reconciliation must upgrade the queued payload to v2 before sending.
        useWorkspaceStateStore.setState({
            sessions: {
                [wsId]: {
                    ...useWorkspaceStateStore.getState().sessions[wsId]!,
                    baseServerVersion: 65,
                    localRevision: 10,
                    dirty: true,
                },
            },
        })
        useSyncQueueStore.getState().enqueueStateSync(wsId, {
            baseServerVersion: 65,
            localRevision: 6,
            schemaVersion: 1,
            payload: {
                period: '6',
                notes: 'Stale queued v1',
                scrollY: 0,
            },
        })

        let sentSyncBody: Record<string, unknown> | null = null
        vi.stubGlobal(
            'fetch',
            vi.fn(async (input, init) => {
                const url = String(input)
                if (url.endsWith(`/v1/workspaces/${wsId}/sync`)) {
                    sentSyncBody = JSON.parse(String(init?.body ?? '{}')) as Record<
                        string,
                        unknown
                    >
                    return new Response(
                        JSON.stringify({
                            syncOperationId: 'sync-v66-upgraded',
                            workspaceId: wsId,
                            idempotencyKey: sentSyncBody.idempotencyKey,
                            outcome: 'SUCCESS',
                            responseStatus: 200,
                            baseServerVersion: 65,
                            localRevision: 10,
                            resultingServerVersion: 66,
                            schemaVersion: 2,
                            snapshotId: 'snap-v66-upgraded',
                            snapshot: {
                                id: 'snap-v66-upgraded',
                                workspaceId: wsId,
                                serverVersion: 66,
                                schemaVersion: 2,
                                snapshotJson: sentSyncBody.snapshotJson,
                                reason: 'sync',
                                createdByUserId: ownerAuth.user.id,
                                deviceSessionId: ownerAuth.sessionId,
                                createdAt: '2026-12-07T01:40:00',
                            },
                            conflict: null,
                            createdAt: '2026-12-07T01:40:00',
                        }),
                        { status: 200, headers: { 'Content-Type': 'application/json' } }
                    )
                }
                return new Response('{}', { status: 404 })
            })
        )

        await flushSyncQueue(wsId)

        expect(sentSyncBody).toMatchObject({
            localRevision: 10,
            schemaVersion: 2,
            snapshotJson: {
                notes: 'Preserved v2 notes',
                workflowStage: 'review',
                selectedComponents: {
                    chartMetric: 'orders',
                    selectedRegion: 'North',
                },
                calculations: {
                    growthAdjustmentPct: 14,
                    targetMarginPct: 26,
                },
            },
        })
        expect(useWorkspaceStateStore.getState().sessions[wsId]).toMatchObject({
            baseServerVersion: 66,
            schemaVersion: 2,
            dirty: false,
        })
    })
})

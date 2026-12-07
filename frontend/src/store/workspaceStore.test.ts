
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { openDB } from 'idb'
import {
    CLIENT_SLUG_MAX_LENGTH,
    useWorkspaceStore,
    WORKSPACES_STORAGE_KEY,
} from './workspaceStore'
import {
    flushPendingStorageOperations,
    resetDbConnectionForTests,
    setActiveStorageScope,
} from './indexedDbStorage'
import { useStorageStatusStore } from './storageStatusStore'
import { useAuthStore, AUTH_STORAGE_KEY } from './authStore'
import {
    STATE_ENGINE_STORAGE_KEY,
    useWorkspaceStateStore,
} from './workspaceStateStore'
import { SYNC_QUEUE_STORAGE_KEY, useSyncQueueStore } from './syncQueueStore'
import { resetApiClientForTests } from '../api/client'
import { flushSyncQueue, resetSyncEngineForTests } from '../services/syncEngine'
import { isWorkspaceDeleted } from './workspaceLifecycle'
import type { AuthResponse } from '../api/types'

const GUEST_WORKSPACES_KEY = `${WORKSPACES_STORAGE_KEY}:guest`

const ownerAuth: AuthResponse = {
    accessToken: 'owner-token',
    refreshToken: 'owner-refresh',
    tokenType: 'Bearer',
    expiresIn: 900,
    sessionId: 'sess-ws-1',
    user: {
        id: 'owner-ws-user-1',
        email: 'owner@flowback.dev',
        displayName: 'Owner User',
        active: true,
        createdAt: '2026-12-01T00:00:00',
        updatedAt: '2026-12-01T00:00:00',
    },
}

describe('workspaceStore', () => {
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
        useWorkspaceStateStore.getState().resetForAccountTransition()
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

        useWorkspaceStore.setState({
            workspaces: [
                {
                    id: '1',
                    name: 'Quarterly Sales Analysis',
                    description: 'Sales performance and revenue trends',
                    updatedAt: 'Demo workspace',
                    isDemo: true,
                },
            ],
            pagination: null,
            remoteError: null,
            lastSyncedAt: null,
        })

        useStorageStatusStore
            .getState()
            .resetKeyForTests(WORKSPACES_STORAGE_KEY, true)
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

    it('adds a new non-demo workspace and persists it to IndexedDB', async () => {
        const id = useWorkspaceStore
            .getState()
            .addWorkspace('Q4 Forecast', 'Revenue projections')

        const workspaces = useWorkspaceStore.getState().workspaces

        expect(workspaces[0]).toMatchObject({
            id,
            name: 'Q4 Forecast',
            description: 'Revenue projections',
            isDemo: false,
        })

        expect(workspaces[0]?.updatedAt).toContain('T')

        await new Promise((resolve) => setTimeout(resolve, 30))

        const db = await openDB('flowback-storage', 1)

        const raw = await db.get(
            'zustand',
            GUEST_WORKSPACES_KEY
        )

        db.close()

        expect(typeof raw).toBe('string')

        const parsed = JSON.parse(raw as string) as {
            state: {
                workspaces: Array<{ id: string; name: string }>
            }
        }

        expect(
            parsed.state.workspaces.some((w) => w.id === id)
        ).toBe(true)
    })

    it('preserves existing persisted workspaces during hydration without overwriting with demo data', async () => {
        const persistedPayload = JSON.stringify({
            state: {
                workspaces: [
                    {
                        id: 'persisted-ws-1',
                        name: 'Persisted User Workspace',
                        description: 'Stored prior to reload',
                        updatedAt: '2026-11-30T12:00:00.000Z',
                        isDemo: false,
                    },
                ],
            },
            version: 0,
        })

        const db = await openDB('flowback-storage', 1)

        await db.put(
            'zustand',
            persistedPayload,
            GUEST_WORKSPACES_KEY
        )

        db.close()

        useStorageStatusStore
            .getState()
            .resetKeyForTests(WORKSPACES_STORAGE_KEY, false)

        await useWorkspaceStore.persist.rehydrate()

        const state = useWorkspaceStore.getState()

        const status =
            useStorageStatusStore.getState().byKey[WORKSPACES_STORAGE_KEY]

        expect(status?.hasHydrated).toBe(true)
        expect(state.workspaces).toHaveLength(1)
        expect(state.workspaces[0]?.id).toBe('persisted-ws-1')
        expect(state.workspaces[0]?.name).toBe('Persisted User Workspace')
    })

    it('cleans up sessions, snapshots, and queue entries on online deletion without affecting other workspaces', async () => {
        const wsDeleteId = 'ws-delete-online'
        const wsKeepId = 'ws-keep-safe'

        useAuthStore.getState().setSessionFromAuthResponse(ownerAuth)
        useWorkspaceStore.setState({
            workspaces: [
                {
                    id: wsDeleteId,
                    name: 'Workspace To Delete',
                    description: 'Delete me',
                    currentServerVersion: 3,
                    schemaVersion: 1,
                    role: 'OWNER',
                    updatedAt: '2026-12-01T10:00:00',
                    isDemo: false,
                    syncStatus: 'synced',
                },
                {
                    id: wsKeepId,
                    name: 'Unrelated Workspace',
                    description: 'Keep me intact',
                    currentServerVersion: 2,
                    schemaVersion: 1,
                    role: 'OWNER',
                    updatedAt: '2026-12-01T10:00:00',
                    isDemo: false,
                    syncStatus: 'synced',
                },
            ],
            pagination: {
                page: 0,
                size: 12,
                totalElements: 2,
                totalPages: 1,
            },
        })

        useWorkspaceStateStore.getState().updateSession(wsDeleteId, {
            notes: 'Notes in deleted workspace',
        })
        useWorkspaceStateStore.getState().createSnapshot(wsDeleteId, 'manual')

        useWorkspaceStateStore.getState().updateSession(wsKeepId, {
            notes: 'Notes that must remain intact',
        })
        useWorkspaceStateStore.getState().createSnapshot(wsKeepId, 'manual')

        fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }))

        await useWorkspaceStore.getState().deleteWorkspaceRemote(wsDeleteId)

        expect(fetchMock).toHaveBeenCalledTimes(1)
        expect(useWorkspaceStore.getState().workspaces.map((w) => w.id)).toEqual([
            wsKeepId,
        ])
        expect(useWorkspaceStore.getState().pagination?.totalElements).toBe(1)

        // Deleted workspace session, snapshots, and queue items removed
        const stateAfter = useWorkspaceStateStore.getState()
        expect(stateAfter.sessions[wsDeleteId]).toBeUndefined()
        expect(
            stateAfter.snapshots.filter((s) => s.workspaceId === wsDeleteId)
        ).toHaveLength(0)

        // Unrelated workspace remains completely untouched
        expect(stateAfter.sessions[wsKeepId]?.notes).toBe(
            'Notes that must remain intact'
        )
        expect(
            stateAfter.snapshots.filter((s) => s.workspaceId === wsKeepId)
        ).toHaveLength(1)

        const queueItems = useSyncQueueStore.getState().items
        expect(
            queueItems.some((item) => item.workspaceId === wsDeleteId)
        ).toBe(false)
        expect(
            queueItems.some((item) => item.workspaceId === wsKeepId)
        ).toBe(true)
    })

    it('supports deleting locally created pending workspaces while offline and cleans up all associated items', async () => {
        useAuthStore.getState().setSessionFromAuthResponse(ownerAuth)
        Object.defineProperty(window.navigator, 'onLine', {
            configurable: true,
            value: false,
        })
        fetchMock.mockRejectedValue(new TypeError('Offline'))

        const createRes = await useWorkspaceStore
            .getState()
            .createWorkspaceRemote({
                name: 'Offline Pending Board',
                description: 'Created while offline',
                clientSlug: 'offline-pending',
            })

        expect(createRes.ok).toBe(true)
        expect(createRes.offlineFallback).toBe(true)
        const pendingId = createRes.workspace!.id

        useWorkspaceStateStore.getState().updateSession(pendingId, {
            notes: 'Offline notes on pending workspace',
        })
        await useWorkspaceStateStore
            .getState()
            .createSnapshotRemote(pendingId, 'manual')

        expect(
            useSyncQueueStore
                .getState()
                .items.filter((i) => i.workspaceId === pendingId).length
        ).toBeGreaterThanOrEqual(2)

        fetchMock.mockClear()

        // Delete while still offline: must succeed locally without calling server DELETE
        await useWorkspaceStore.getState().deleteWorkspaceRemote(pendingId)

        expect(fetchMock).not.toHaveBeenCalled()
        expect(
            useWorkspaceStore
                .getState()
                .workspaces.some((w) => w.id === pendingId)
        ).toBe(false)
        expect(
            useWorkspaceStateStore.getState().sessions[pendingId]
        ).toBeUndefined()
        expect(
            useWorkspaceStateStore
                .getState()
                .snapshots.filter((s) => s.workspaceId === pendingId)
        ).toHaveLength(0)
        expect(
            useSyncQueueStore
                .getState()
                .items.filter((i) => i.workspaceId === pendingId)
        ).toHaveLength(0)
    })

    it('prunes orphaned state and queue entries when workspace catalog refreshes and drops deleted workspaces', async () => {
        const orphanId = 'ws-orphan-removed-on-server'
        const activeId = 'ws-active-on-server'

        useAuthStore.getState().setSessionFromAuthResponse(ownerAuth)
        useWorkspaceStore.setState({
            workspaces: [
                {
                    id: orphanId,
                    name: 'Deleted Elsewhere',
                    description: 'Stale',
                    currentServerVersion: 1,
                    schemaVersion: 1,
                    role: 'OWNER',
                    updatedAt: '2026-12-01T10:00:00',
                    isDemo: false,
                    syncStatus: 'synced',
                },
                {
                    id: activeId,
                    name: 'Active Server Workspace',
                    description: 'Valid',
                    currentServerVersion: 2,
                    schemaVersion: 1,
                    role: 'OWNER',
                    updatedAt: '2026-12-01T10:00:00',
                    isDemo: false,
                    syncStatus: 'synced',
                },
            ],
        })

        useWorkspaceStateStore.getState().updateSession(orphanId, {
            notes: 'Orphaned notes',
        })
        useWorkspaceStateStore.getState().createSnapshot(orphanId, 'manual')
        useWorkspaceStateStore.getState().updateSession(activeId, {
            notes: 'Active notes',
        })

        fetchMock.mockResolvedValueOnce(
            new Response(
                JSON.stringify({
                    content: [
                        {
                            id: activeId,
                            name: 'Active Server Workspace',
                            dashboardId: 'sales-analytics',
                            clientSlug: 'active',
                            currentServerVersion: 2,
                            schemaVersion: 1,
                            role: 'OWNER',
                            createdAt: '2026-12-01T10:00:00',
                            updatedAt: '2026-12-01T10:00:00',
                        },
                    ],
                    page: 0,
                    size: 12,
                    totalElements: 1,
                    totalPages: 1,
                }),
                { status: 200 }
            )
        )

        await useWorkspaceStore.getState().fetchWorkspaces(0, 12)

        expect(
            useWorkspaceStateStore.getState().sessions[orphanId]
        ).toBeUndefined()
        expect(
            useWorkspaceStateStore
                .getState()
                .snapshots.filter((s) => s.workspaceId === orphanId)
        ).toHaveLength(0)
        expect(
            useSyncQueueStore
                .getState()
                .items.filter((i) => i.workspaceId === orphanId)
        ).toHaveLength(0)

        expect(
            useWorkspaceStateStore.getState().sessions[activeId]?.notes
        ).toBe('Active notes')
    })

    it('drops in-flight sync results safely if workspace is deleted before flush completes', async () => {
        const wsId = 'ws-inflight-delete'
        useAuthStore.getState().setSessionFromAuthResponse(ownerAuth)
        useWorkspaceStore.setState({
            workspaces: [
                {
                    id: wsId,
                    name: 'Deleting Mid-Sync',
                    description: 'Test',
                    currentServerVersion: 1,
                    schemaVersion: 1,
                    role: 'OWNER',
                    updatedAt: '2026-12-01T10:00:00',
                    isDemo: false,
                    syncStatus: 'synced',
                },
            ],
        })
        useWorkspaceStateStore.getState().updateSession(wsId, {
            notes: 'In-flight edit',
        })

        let resolveSync!: (res: Response) => void
        fetchMock.mockImplementation((input, init) => {
            const url = String(input)
            if (url.endsWith('/sync')) {
                return new Promise<Response>((resolve) => {
                    resolveSync = resolve
                })
            }
            if (url.endsWith(`/v1/workspaces/${wsId}`) && init?.method === 'DELETE') {
                return Promise.resolve(new Response(null, { status: 204 }))
            }
            return Promise.resolve(new Response('{}', { status: 404 }))
        })

        const pendingFlush = flushSyncQueue(wsId)
        await vi.waitFor(() => {
            expect(resolveSync).toBeTypeOf('function')
        })

        await useWorkspaceStore.getState().deleteWorkspaceRemote(wsId)

        resolveSync(
            new Response(
                JSON.stringify({
                    syncOperationId: 'op-late',
                    workspaceId: wsId,
                    idempotencyKey: 'k-late',
                    outcome: 'SUCCESS',
                    responseStatus: 200,
                    baseServerVersion: 1,
                    localRevision: 1,
                    resultingServerVersion: 2,
                    schemaVersion: 1,
                    snapshotId: 'snap-late',
                    snapshot: {
                        id: 'snap-late',
                        workspaceId: wsId,
                        serverVersion: 2,
                        schemaVersion: 1,
                        snapshotJson: { period: '6', notes: 'Late', scrollY: 0 },
                        reason: 'sync',
                        createdByUserId: ownerAuth.user.id,
                        deviceSessionId: ownerAuth.sessionId,
                        createdAt: '2026-12-01T12:00:00',
                    },
                    conflict: null,
                    createdAt: '2026-12-01T12:00:00',
                }),
                { status: 200 }
            )
        )

        await pendingFlush

        expect(useWorkspaceStateStore.getState().sessions[wsId]).toBeUndefined()
        expect(
            useWorkspaceStateStore
                .getState()
                .snapshots.filter((s) => s.workspaceId === wsId)
        ).toHaveLength(0)
        expect(
            useSyncQueueStore
                .getState()
                .items.filter((i) => i.workspaceId === wsId)
        ).toHaveLength(0)
    })

    it('does not recreate or reconcile a workspace deleted while 409 recovery GET is in flight', async () => {
        useAuthStore.getState().setSessionFromAuthResponse(ownerAuth)
        Object.defineProperty(window.navigator, 'onLine', {
            configurable: true,
            value: false,
        })
        fetchMock.mockRejectedValue(new TypeError('Offline'))

        const createRes = await useWorkspaceStore
            .getState()
            .createWorkspaceRemote({
                name: 'Pending 409 Race WS',
                description: 'Created offline before 409 recovery',
                clientSlug: 'pending-409-race',
            })

        expect(createRes.ok).toBe(true)
        expect(createRes.offlineFallback).toBe(true)
        const pendingId = createRes.workspace!.id

        useWorkspaceStateStore.getState().updateSession(pendingId, {
            notes: 'Queued local edit during pending create',
        })
        await useWorkspaceStateStore
            .getState()
            .createSnapshotRemote(pendingId, 'manual')

        expect(
            useSyncQueueStore
                .getState()
                .items.filter((i) => i.workspaceId === pendingId).length
        ).toBeGreaterThanOrEqual(2)

        // Go back online and trigger flush where POST returns 409 and recovery GET stays in flight.
        Object.defineProperty(window.navigator, 'onLine', {
            configurable: true,
            value: true,
        })
        fetchMock.mockReset()

        let resolveGetExisting!: (res: Response) => void
        let postCount = 0
        let getCount = 0
        fetchMock.mockImplementation((input, init) => {
            const url = String(input)
            const method = init?.method ?? 'GET'
            if (url.endsWith('/v1/workspaces') && method === 'POST') {
                postCount += 1
                return Promise.resolve(
                    new Response(
                        JSON.stringify({
                            status: 409,
                            error: 'Conflict',
                            message: 'Workspace already exists',
                        }),
                        { status: 409 }
                    )
                )
            }
            if (url.endsWith(`/v1/workspaces/${pendingId}`) && method === 'GET') {
                getCount += 1
                return new Promise<Response>((resolve) => {
                    resolveGetExisting = resolve
                })
            }
            return Promise.resolve(new Response('{}', { status: 404 }))
        })

        const pendingFlush = flushSyncQueue(pendingId)
        await vi.waitFor(() => {
            expect(resolveGetExisting).toBeTypeOf('function')
        })

        // User deletes the pending workspace while the 409 recovery GET is still in flight.
        await useWorkspaceStore.getState().deleteWorkspaceRemote(pendingId)

        // Recovery GET later resolves with the remote workspace record.
        resolveGetExisting(
            new Response(
                JSON.stringify({
                    id: pendingId,
                    name: 'Pending 409 Race WS',
                    dashboardId: 'sales-analytics',
                    clientSlug: 'pending-409-race',
                    currentServerVersion: 1,
                    schemaVersion: 1,
                    role: 'OWNER',
                    createdAt: '2026-12-01T10:00:00',
                    updatedAt: '2026-12-01T10:00:00',
                }),
                { status: 200 }
            )
        )

        await pendingFlush

        expect(postCount).toBe(1)
        expect(getCount).toBe(1)
        expect(isWorkspaceDeleted(pendingId)).toBe(true)
        expect(
            useWorkspaceStore
                .getState()
                .workspaces.some((w) => w.id === pendingId)
        ).toBe(false)
        expect(
            useWorkspaceStateStore.getState().sessions[pendingId]
        ).toBeUndefined()
        expect(
            useWorkspaceStateStore
                .getState()
                .snapshots.filter((s) => s.workspaceId === pendingId)
        ).toHaveLength(0)
        expect(
            useSyncQueueStore
                .getState()
                .items.filter((i) => i.workspaceId === pendingId)
        ).toHaveLength(0)
    })

    it('validates clientSlug at 100-character backend limit for create and update and preserves role permissions', async () => {
        expect(CLIENT_SLUG_MAX_LENGTH).toBe(100)
        useAuthStore.getState().setSessionFromAuthResponse(ownerAuth)

        const slug100 = 'a'.repeat(100)
        const slug101 = 'a'.repeat(101)

        // 101 chars rejected before API call on create
        const invalidCreate = await useWorkspaceStore
            .getState()
            .createWorkspaceRemote({
                name: 'Invalid Slug WS',
                clientSlug: slug101,
            })
        expect(invalidCreate.ok).toBe(false)
        expect(invalidCreate.error).toMatch(/100 characters/i)
        expect(fetchMock).not.toHaveBeenCalled()

        // 100 chars accepted on create
        fetchMock.mockResolvedValueOnce(
            new Response(
                JSON.stringify({
                    id: 'ws-slug-100',
                    name: 'Valid Slug WS',
                    dashboardId: 'sales-analytics',
                    clientSlug: slug100,
                    currentServerVersion: 0,
                    schemaVersion: 1,
                    role: 'OWNER',
                    createdAt: '2026-12-01T10:00:00',
                    updatedAt: '2026-12-01T10:00:00',
                }),
                { status: 201 }
            )
        )
        const validCreate = await useWorkspaceStore
            .getState()
            .createWorkspaceRemote({
                name: 'Valid Slug WS',
                clientSlug: `  ${slug100}  `,
            })
        expect(validCreate.ok).toBe(true)
        expect(validCreate.workspace?.clientSlug).toBe(slug100)

        // 101 chars rejected on update before API call
        await expect(
            useWorkspaceStore.getState().updateWorkspaceRemote('ws-slug-100', {
                name: 'Valid Slug WS',
                clientSlug: slug101,
            })
        ).rejects.toThrow(/100 characters/i)
        expect(fetchMock).toHaveBeenCalledTimes(1)

        // EDITOR cannot delete workspace, VIEWER cannot update workspace
        useWorkspaceStore.setState({
            workspaces: [
                {
                    id: 'ws-editor',
                    name: 'Editor WS',
                    description: 'Editor',
                    role: 'EDITOR',
                    updatedAt: '2026-12-01T10:00:00',
                    syncStatus: 'synced',
                },
                {
                    id: 'ws-viewer',
                    name: 'Viewer WS',
                    description: 'Viewer',
                    role: 'VIEWER',
                    updatedAt: '2026-12-01T10:00:00',
                    syncStatus: 'synced',
                },
            ],
        })

        await expect(
            useWorkspaceStore.getState().deleteWorkspaceRemote('ws-editor')
        ).rejects.toThrow(/owner/i)
        await expect(
            useWorkspaceStore.getState().updateWorkspaceRemote('ws-viewer', {
                name: 'Nope',
            })
        ).rejects.toThrow(/viewer/i)

        // EDITOR can update within 100-char limit
        fetchMock.mockResolvedValueOnce(
            new Response(
                JSON.stringify({
                    id: 'ws-editor',
                    name: 'Editor WS Updated',
                    dashboardId: 'sales-analytics',
                    clientSlug: slug100,
                    currentServerVersion: 1,
                    schemaVersion: 1,
                    role: 'EDITOR',
                    createdAt: '2026-12-01T10:00:00',
                    updatedAt: '2026-12-01T11:00:00',
                }),
                { status: 200 }
            )
        )
        const updatedEditor = await useWorkspaceStore
            .getState()
            .updateWorkspaceRemote('ws-editor', {
                name: 'Editor WS Updated',
                clientSlug: slug100,
            })
        expect(updatedEditor.name).toBe('Editor WS Updated')
        expect(updatedEditor.clientSlug).toBe(slug100)
    })

    it('updates auto-generated Server v descriptions on version advance while preserving custom descriptions', async () => {
        useAuthStore.getState().setSessionFromAuthResponse(ownerAuth)

        useWorkspaceStore.setState({
            workspaces: [
                {
                    id: 'ws-gen-desc',
                    name: 'Generated Desc WS',
                    description: 'business-analyst · Server v58',
                    dashboardId: 'business-analyst',
                    currentServerVersion: 58,
                    schemaVersion: 1,
                    role: 'OWNER',
                    updatedAt: '2026-12-06T12:00:00',
                    isDemo: false,
                    syncStatus: 'synced',
                },
                {
                    id: 'ws-custom-desc',
                    name: 'Custom Desc WS',
                    description: 'Quarterly executive review workspace',
                    dashboardId: 'business-analyst',
                    currentServerVersion: 58,
                    schemaVersion: 1,
                    role: 'OWNER',
                    updatedAt: '2026-12-06T12:00:00',
                    isDemo: false,
                    syncStatus: 'synced',
                },
            ],
        })

        // 1. setWorkspaceServerVersion updates generated description without clobbering custom description
        useWorkspaceStore
            .getState()
            .setWorkspaceServerVersion('ws-gen-desc', 65, '2026-12-07T01:00:00')
        useWorkspaceStore
            .getState()
            .setWorkspaceServerVersion(
                'ws-custom-desc',
                65,
                '2026-12-07T01:00:00'
            )

        expect(
            useWorkspaceStore
                .getState()
                .workspaces.find((w) => w.id === 'ws-gen-desc')?.description
        ).toBe('business-analyst · Server v65')
        expect(
            useWorkspaceStore
                .getState()
                .workspaces.find((w) => w.id === 'ws-custom-desc')?.description
        ).toBe('Quarterly executive review workspace')

        // 2. fetchWorkspaces (mapWorkspaceResponse) also refreshes generated description to v68 while keeping custom description
        fetchMock.mockResolvedValueOnce(
            new Response(
                JSON.stringify({
                    content: [
                        {
                            id: 'ws-gen-desc',
                            name: 'Generated Desc WS',
                            dashboardId: 'business-analyst',
                            clientSlug: null,
                            currentServerVersion: 68,
                            schemaVersion: 2,
                            role: 'OWNER',
                            createdAt: '2026-12-01T10:00:00',
                            updatedAt: '2026-12-07T01:35:18',
                        },
                        {
                            id: 'ws-custom-desc',
                            name: 'Custom Desc WS',
                            dashboardId: 'business-analyst',
                            clientSlug: null,
                            currentServerVersion: 68,
                            schemaVersion: 2,
                            role: 'OWNER',
                            createdAt: '2026-12-01T10:00:00',
                            updatedAt: '2026-12-07T01:35:18',
                        },
                    ],
                    page: 0,
                    size: 20,
                    totalElements: 2,
                    totalPages: 1,
                }),
                { status: 200 }
            )
        )

        await useWorkspaceStore.getState().fetchWorkspaces(0, 20)

        expect(
            useWorkspaceStore
                .getState()
                .workspaces.find((w) => w.id === 'ws-gen-desc')?.description
        ).toBe('business-analyst · Server v68')
        expect(
            useWorkspaceStore
                .getState()
                .workspaces.find((w) => w.id === 'ws-custom-desc')?.description
        ).toBe('Quarterly executive review workspace')
    })
})

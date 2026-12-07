import { ApiError } from '../api/client'
import { conflictsApi } from '../api/conflicts'
import { snapshotsApi } from '../api/snapshots'
import { syncApi } from '../api/sync'
import { workspacesApi } from '../api/workspaces'
import type {
    ConflictResponse,
    ResolveConflictRequest,
    SyncResponse,
    WorkspaceSnapshotPayload,
} from '../api/types'
import { useAuthStore } from '../store/authStore'
import {
    SYNC_QUEUE_STORAGE_KEY,
    useSyncQueueStore,
    type SyncQueueItem,
} from '../store/syncQueueStore'
import {
    buildSnapshotPayload,
    resolvePayloadSchemaVersion,
    STATE_ENGINE_STORAGE_KEY,
    useWorkspaceStateStore,
} from '../store/workspaceStateStore'
import {
    canEditWorkspace,
    WORKSPACES_STORAGE_KEY,
    useWorkspaceStore,
} from '../store/workspaceStore'
import {
    isWorkspaceDeleted,
    onWorkspaceDeleted,
} from '../store/workspaceLifecycle'
import { useStorageStatusStore } from '../store/storageStatusStore'

const TYPE_PRIORITY: Record<SyncQueueItem['type'], number> = {
    CREATE_WORKSPACE: 0,
    CREATE_SNAPSHOT: 1,
    SYNC_STATE: 2,
}

const syncTimers = new Map<string, ReturnType<typeof setTimeout>>()
let activeFlushPromise: Promise<void> | null = null
let pendingReflushRequested = false

function isRetryableSyncError(err: unknown): boolean {
    return (
        err instanceof ApiError && (err.isNetworkError || err.status >= 500)
    )
}

function isBrowserOnline(): boolean {
    if (typeof navigator === 'undefined') return true
    return navigator.onLine !== false
}

function isSameAuthContext(
    startedAuthEpoch: number,
    startedUserId: string | null
): boolean {
    const auth = useAuthStore.getState()
    return (
        auth.authEpoch === startedAuthEpoch &&
        (auth.user?.id ?? null) === startedUserId
    )
}

interface PersistHydrationHandle {
    hasHydrated: () => boolean
    onFinishHydration: (cb: () => void) => () => void
}

async function waitForStoreHydration(
    storageKey: string,
    persistApi?: PersistHydrationHandle
): Promise<void> {
    if (
        (persistApi && persistApi.hasHydrated()) ||
        useStorageStatusStore.getState().byKey[storageKey]?.hasHydrated
    ) {
        return
    }

    await new Promise<void>((resolve) => {
        let settled = false
        let unsubPersist: (() => void) | undefined

        const done = () => {
            if (settled) return
            settled = true
            unsubPersist?.()
            unsubStatus()
            resolve()
        }

        const unsubStatus = useStorageStatusStore.subscribe((state) => {
            if (state.byKey[storageKey]?.hasHydrated) {
                done()
            }
        })
        if (persistApi) {
            unsubPersist = persistApi.onFinishHydration(done)
        }

        if (
            (persistApi && persistApi.hasHydrated()) ||
            useStorageStatusStore.getState().byKey[storageKey]?.hasHydrated
        ) {
            done()
        }
    })
}

function isStoreHydrated(
    storageKey: string,
    persistApi?: PersistHydrationHandle
): boolean {
    return Boolean(
        (persistApi && persistApi.hasHydrated()) ||
        useStorageStatusStore.getState().byKey[storageKey]?.hasHydrated
    )
}

function areRequiredStoresHydrated(): boolean {
    return (
        isStoreHydrated(SYNC_QUEUE_STORAGE_KEY, useSyncQueueStore.persist) &&
        isStoreHydrated(
            STATE_ENGINE_STORAGE_KEY,
            useWorkspaceStateStore.persist
        ) &&
        isStoreHydrated(WORKSPACES_STORAGE_KEY, useWorkspaceStore.persist)
    )
}

async function ensureStoresHydrated(): Promise<void> {
    await Promise.all([
        waitForStoreHydration(
            SYNC_QUEUE_STORAGE_KEY,
            useSyncQueueStore.persist
        ),
        waitForStoreHydration(
            STATE_ENGINE_STORAGE_KEY,
            useWorkspaceStateStore.persist
        ),
        waitForStoreHydration(
            WORKSPACES_STORAGE_KEY,
            useWorkspaceStore.persist
        ),
    ])
}

async function waitForAuthReady(): Promise<boolean> {
    if (!useAuthStore.getState().isBootstrapping) {
        return useAuthStore.getState().isAuthenticated
    }

    await new Promise<void>((resolve) => {
        let settled = false
        const unsub = useAuthStore.subscribe((state) => {
            if (!state.isBootstrapping && !settled) {
                settled = true
                unsub()
                resolve()
            }
        })
        if (!useAuthStore.getState().isBootstrapping && !settled) {
            settled = true
            unsub()
            resolve()
        }
    })

    return useAuthStore.getState().isAuthenticated
}

function reconcilePendingQueueFromStores(): void {
    const queue = useSyncQueueStore.getState()
    const workspaces = useWorkspaceStore.getState().workspaces
    const { sessions, snapshots } = useWorkspaceStateStore.getState()

    const queuedWsCreateIds = new Set(
        queue.items
            .filter((item) => item.type === 'CREATE_WORKSPACE')
            .map((item) => item.workspaceId)
    )
    for (const workspace of workspaces) {
        if (
            !workspace.isDemo &&
            !isWorkspaceDeleted(workspace.id) &&
            workspace.syncStatus === 'pending' &&
            !queuedWsCreateIds.has(workspace.id)
        ) {
            queue.enqueueWorkspaceCreate(workspace.id, {
                name: workspace.name,
                description: workspace.description,
                dashboardId: workspace.dashboardId,
                clientSlug: workspace.clientSlug,
                schemaVersion: workspace.schemaVersion,
            })
        }
    }

    const queuedSnapIds = new Set(
        queue.items
            .filter((item) => item.type === 'CREATE_SNAPSHOT' && item.snapshotId)
            .map((item) => item.snapshotId as string)
    )
    const pendingSnapshots = [...snapshots]
        .filter(
            (snapshot) =>
                snapshot.syncStatus === 'pending' &&
                !isWorkspaceDeleted(snapshot.workspaceId) &&
                !queuedSnapIds.has(snapshot.id)
        )
        .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt))

    for (const snapshot of pendingSnapshots) {
        const ws = workspaces.find((w) => w.id === snapshot.workspaceId)
        if (ws?.isDemo || (ws && !canEditWorkspace(ws.role))) {
            continue
        }
        queue.enqueueSnapshotCreate(
            snapshot.workspaceId,
            snapshot.id,
            ws?.currentServerVersion ?? 0
        )
    }

    const queuedStateByWs = new Map(
        queue.items
            .filter((item) => item.type === 'SYNC_STATE')
            .map((item) => [item.workspaceId, item])
    )
    for (const [workspaceId, session] of Object.entries(sessions)) {
        if (!session?.dirty || isWorkspaceDeleted(workspaceId)) {
            continue
        }
        const existingStateItem = queuedStateByWs.get(workspaceId)
        if (existingStateItem) {
            const sessionRev = session.localRevision ?? 1
            const queuedRev = existingStateItem.localRevision ?? 0
            if (
                sessionRev <= queuedRev ||
                existingStateItem.status === 'syncing' ||
                existingStateItem.status === 'conflict'
            ) {
                continue
            }
        }
        const ws = workspaces.find((w) => w.id === workspaceId)
        if (ws?.isDemo || (ws && !canEditWorkspace(ws.role))) {
            continue
        }
        const openConflicts = queue.conflictsByWorkspace[workspaceId] ?? []
        if (openConflicts.length > 0) {
            continue
        }

        queue.enqueueStateSync(workspaceId, {
            baseServerVersion:
                session.baseServerVersion ?? ws?.currentServerVersion ?? 0,
            localRevision: session.localRevision ?? 1,
            schemaVersion: resolvePayloadSchemaVersion(
                session,
                ws?.schemaVersion ?? 1
            ),
            payload: buildSnapshotPayload(session),
        })
    }
}

async function processWorkspaceCreateItem(
    item: SyncQueueItem,
    startedAuthEpoch: number,
    startedUserId: string | null
): Promise<'done' | 'network-stop' | 'failed'> {
    const queue = useSyncQueueStore.getState()
    if (isWorkspaceDeleted(item.workspaceId)) {
        queue.removeWorkspaceItems(item.workspaceId)
        return 'done'
    }
    if (!item.workspacePayload) {
        queue.removeItem(item.id)
        return 'done'
    }

    queue.markItemStatus(item.id, 'syncing')
    try {
        const created = await workspacesApi.create({
            id: item.workspaceId,
            name: item.workspacePayload.name,
            dashboardId: item.workspacePayload.dashboardId,
            clientSlug: item.workspacePayload.clientSlug,
            schemaVersion: item.workspacePayload.schemaVersion,
        })
        if (!isSameAuthContext(startedAuthEpoch, startedUserId)) {
            return 'network-stop'
        }
        if (isWorkspaceDeleted(item.workspaceId)) {
            queue.removeWorkspaceItems(item.workspaceId)
            return 'done'
        }
        useWorkspaceStore.getState().reconcileRemoteWorkspace(created)
        queue.removeItem(item.id)
        return 'done'
    } catch (err) {
        if (!isSameAuthContext(startedAuthEpoch, startedUserId)) {
            return 'network-stop'
        }
        if (err instanceof ApiError && err.status === 409) {
            try {
                const existing = await workspacesApi.getById(item.workspaceId)
                if (!isSameAuthContext(startedAuthEpoch, startedUserId)) {
                    return 'network-stop'
                }
                if (isWorkspaceDeleted(item.workspaceId)) {
                    queue.removeWorkspaceItems(item.workspaceId)
                    return 'done'
                }
                useWorkspaceStore.getState().reconcileRemoteWorkspace(existing)
                queue.removeItem(item.id)
                return 'done'
            } catch {
                if (!isSameAuthContext(startedAuthEpoch, startedUserId)) {
                    return 'network-stop'
                }
                if (isWorkspaceDeleted(item.workspaceId)) {
                    queue.removeWorkspaceItems(item.workspaceId)
                    return 'done'
                }
                // Fall through to error handling below
            }
        }
        if (isWorkspaceDeleted(item.workspaceId)) {
            queue.removeWorkspaceItems(item.workspaceId)
            return 'done'
        }

        const message =
            err instanceof Error ? err.message : 'Workspace sync failed'
        if (isRetryableSyncError(err)) {
            queue.markItemStatus(item.id, 'pending', message, true)
            queue.setSyncSummary({ lastSyncError: message })
            return 'network-stop'
        }

        queue.markItemStatus(item.id, 'failed', message, true)
        queue.setSyncSummary({ lastSyncError: message })
        return 'failed'
    }
}

async function processSnapshotCreateItem(
    item: SyncQueueItem,
    startedAuthEpoch: number,
    startedUserId: string | null
): Promise<'done' | 'network-stop' | 'failed'> {
    const queue = useSyncQueueStore.getState()
    if (isWorkspaceDeleted(item.workspaceId)) {
        queue.removeWorkspaceItems(item.workspaceId)
        return 'done'
    }
    const snapshotId = item.snapshotId
    if (!snapshotId) {
        queue.removeItem(item.id)
        return 'done'
    }

    const stateStore = useWorkspaceStateStore.getState()
    const snapshot = stateStore.snapshots.find((s) => s.id === snapshotId)
    if (!snapshot || snapshot.syncStatus === 'synced') {
        queue.removeItem(item.id)
        return 'done'
    }

    const ws = useWorkspaceStore
        .getState()
        .workspaces.find((w) => w.id === item.workspaceId)
    if (ws && !canEditWorkspace(ws.role)) {
        queue.markItemStatus(
            item.id,
            'failed',
            'Viewers cannot sync snapshots in this workspace.'
        )
        return 'failed'
    }

    queue.markItemStatus(item.id, 'syncing')
    try {
        const response = await snapshotsApi.create(item.workspaceId, {
            id: snapshot.id,
            snapshotJson: buildSnapshotPayload(snapshot),
            schemaVersion: resolvePayloadSchemaVersion(snapshot, 1),
            reason: snapshot.reason ?? 'manual',
        })
        if (!isSameAuthContext(startedAuthEpoch, startedUserId)) {
            return 'network-stop'
        }
        if (isWorkspaceDeleted(item.workspaceId)) {
            queue.removeWorkspaceItems(item.workspaceId)
            return 'done'
        }
        useWorkspaceStateStore
            .getState()
            .applySnapshotSynced(item.workspaceId, snapshot.id, response)
        return 'done'
    } catch (err) {
        if (!isSameAuthContext(startedAuthEpoch, startedUserId)) {
            return 'network-stop'
        }
        if (err instanceof ApiError && err.status === 409) {
            try {
                const existing = await snapshotsApi.getById(
                    item.workspaceId,
                    snapshot.id
                )
                if (!isSameAuthContext(startedAuthEpoch, startedUserId)) {
                    return 'network-stop'
                }
                useWorkspaceStateStore
                    .getState()
                    .applySnapshotSynced(item.workspaceId, snapshot.id, existing)
                return 'done'
            } catch {
                if (!isSameAuthContext(startedAuthEpoch, startedUserId)) {
                    return 'network-stop'
                }
                // Fall through to error handling below
            }
        }

        const message =
            err instanceof Error ? err.message : 'Snapshot sync failed'
        if (isRetryableSyncError(err)) {
            queue.markItemStatus(item.id, 'pending', message, true)
            queue.setSyncSummary({ lastSyncError: message })
            return 'network-stop'
        }

        queue.markItemStatus(item.id, 'failed', message, true)
        queue.setSyncSummary({ lastSyncError: message })
        return 'failed'
    }
}

async function processStateSyncItem(
    item: SyncQueueItem,
    startedAuthEpoch: number,
    startedUserId: string | null
): Promise<'done' | 'conflict' | 'network-stop' | 'failed'> {
    const queue = useSyncQueueStore.getState()
    if (isWorkspaceDeleted(item.workspaceId)) {
        queue.removeWorkspaceItems(item.workspaceId)
        return 'done'
    }
    if (!item.payload) {
        queue.removeItem(item.id)
        return 'done'
    }

    const existingConflicts =
        queue.conflictsByWorkspace[item.workspaceId] ?? []
    if (existingConflicts.length > 0) {
        queue.markItemStatus(
            item.id,
            'conflict',
            'Resolve open conflict before syncing'
        )
        return 'conflict'
    }

    const idempotencyKey = item.idempotencyKey ?? crypto.randomUUID()
    const workspace = useWorkspaceStore
        .getState()
        .workspaces.find((w) => w.id === item.workspaceId)
    if (workspace && !canEditWorkspace(workspace.role)) {
        queue.markItemStatus(
            item.id,
            'failed',
            'Viewers cannot synchronize state in this workspace.'
        )
        return 'failed'
    }
    const baseServerVersion =
        item.baseServerVersion ?? workspace?.currentServerVersion ?? 0
    const localRevision = item.localRevision ?? 0
    const schemaVersion = resolvePayloadSchemaVersion(
        {
            ...item.payload,
            schemaVersion: item.schemaVersion,
        },
        workspace?.schemaVersion ?? 1
    )

    queue.markItemStatus(item.id, 'syncing')

    try {
        const response: SyncResponse = await syncApi.synchronize(
            item.workspaceId,
            {
                idempotencyKey,
                baseServerVersion,
                localRevision,
                schemaVersion,
                snapshotJson: buildSnapshotPayload(item.payload),
            }
        )

        if (!isSameAuthContext(startedAuthEpoch, startedUserId)) {
            return 'network-stop'
        }
        if (isWorkspaceDeleted(item.workspaceId)) {
            queue.removeWorkspaceItems(item.workspaceId)
            return 'done'
        }

        if (response.outcome === 'CONFLICT' && response.conflict) {
            queue.addConflict(response.conflict)
            queue.markItemStatus(
                item.id,
                'conflict',
                `Conflict against Server v${response.conflict.serverVersion}`
            )
            useWorkspaceStore
                .getState()
                .setWorkspaceServerVersion(
                    item.workspaceId,
                    response.resultingServerVersion,
                    response.createdAt
                )
            return 'conflict'
        }

        useWorkspaceStateStore
            .getState()
            .applySyncSuccess(item.workspaceId, response)

        const latestItem = useSyncQueueStore
            .getState()
            .items.find((entry) => entry.id === item.id)
        if (
            latestItem &&
            (latestItem.localRevision ?? 0) > localRevision
        ) {
            useSyncQueueStore
                .getState()
                .updateQueuedStateBaseVersion(
                    item.workspaceId,
                    response.resultingServerVersion
                )
        } else {
            queue.removeItem(item.id)
        }

        return 'done'
    } catch (err) {
        if (!isSameAuthContext(startedAuthEpoch, startedUserId)) {
            return 'network-stop'
        }
        const message =
            err instanceof Error ? err.message : 'State sync failed'
        if (isRetryableSyncError(err)) {
            queue.markItemStatus(item.id, 'pending', message, true)
            queue.setSyncSummary({ lastSyncError: message })
            return 'network-stop'
        }

        queue.markItemStatus(item.id, 'failed', message, true)
        queue.setSyncSummary({ lastSyncError: message })
        return 'failed'
    }
}

export async function flushSyncQueue(
    workspaceIdFilter?: string
): Promise<void> {
    if (activeFlushPromise) {
        pendingReflushRequested = true
        return activeFlushPromise
    }

    activeFlushPromise = (async () => {
        let startedProcessing = false
        let startedAuthEpoch = useAuthStore.getState().authEpoch
        let startedUserId = useAuthStore.getState().user?.id ?? null

        try {
            await ensureStoresHydrated()

            const isAuthed = await waitForAuthReady()
            if (!isAuthed) {
                return
            }

            startedAuthEpoch = useAuthStore.getState().authEpoch
            startedUserId = useAuthStore.getState().user?.id ?? null

            const online = isBrowserOnline()
            if (useSyncQueueStore.getState().isOnline !== online) {
                useSyncQueueStore.getState().setOnline(online)
            }
            if (!online) {
                return
            }

            reconcilePendingQueueFromStores()

            const initialPending = useSyncQueueStore
                .getState()
                .items.filter(
                    (item) =>
                        (!workspaceIdFilter ||
                            item.workspaceId === workspaceIdFilter) &&
                        item.status !== 'conflict'
                )
            if (initialPending.length === 0) {
                return
            }

            startedProcessing = true
            useSyncQueueStore.getState().setProcessing(true)
            useSyncQueueStore.getState().setSyncSummary({ lastSyncError: null })

            const ordered = [...initialPending].sort((a, b) => {
                const priorityDiff =
                    TYPE_PRIORITY[a.type] - TYPE_PRIORITY[b.type]
                if (priorityDiff !== 0) return priorityDiff
                return Date.parse(a.createdAt) - Date.parse(b.createdAt)
            })

            for (const queuedSnapshot of ordered) {
                if (
                    !isSameAuthContext(startedAuthEpoch, startedUserId) ||
                    !useAuthStore.getState().isAuthenticated ||
                    !isBrowserOnline()
                ) {
                    if (isSameAuthContext(startedAuthEpoch, startedUserId)) {
                        useSyncQueueStore
                            .getState()
                            .setOnline(isBrowserOnline())
                    }
                    break
                }

                // Re-read latest item from store in case earlier queue steps updated its baseServerVersion
                const item = useSyncQueueStore
                    .getState()
                    .items.find((entry) => entry.id === queuedSnapshot.id)
                if (!item || item.status === 'conflict') {
                    continue
                }

                let outcome: 'done' | 'conflict' | 'network-stop' | 'failed' =
                    'done'

                if (item.type === 'CREATE_WORKSPACE') {
                    outcome = await processWorkspaceCreateItem(
                        item,
                        startedAuthEpoch,
                        startedUserId
                    )
                } else if (item.type === 'CREATE_SNAPSHOT') {
                    outcome = await processSnapshotCreateItem(
                        item,
                        startedAuthEpoch,
                        startedUserId
                    )
                } else if (item.type === 'SYNC_STATE') {
                    outcome = await processStateSyncItem(
                        item,
                        startedAuthEpoch,
                        startedUserId
                    )
                }

                if (
                    outcome === 'network-stop' ||
                    !isSameAuthContext(startedAuthEpoch, startedUserId)
                ) {
                    break
                }
            }

            if (isSameAuthContext(startedAuthEpoch, startedUserId)) {
                useSyncQueueStore
                    .getState()
                    .setSyncSummary({ lastAutoSyncAt: new Date().toISOString() })
            }
        } finally {
            const sameContext = isSameAuthContext(
                startedAuthEpoch,
                startedUserId
            )
            if (startedProcessing && sameContext) {
                useSyncQueueStore.getState().setProcessing(false)
            }
            activeFlushPromise = null

            const shouldReflush =
                pendingReflushRequested &&
                sameContext &&
                isBrowserOnline() &&
                useAuthStore.getState().isAuthenticated &&
                !useAuthStore.getState().isBootstrapping
            pendingReflushRequested = false

            if (shouldReflush) {
                void flushSyncQueue()
            }
        }
    })()

    return activeFlushPromise
}

export function scheduleWorkspaceSync(
    workspaceId: string,
    delayMs = 1200
): void {
    const ws = useWorkspaceStore
        .getState()
        .workspaces.find((w) => w.id === workspaceId)
    if (ws?.isDemo || (ws && !canEditWorkspace(ws.role))) {
        return
    }

    const existingTimer = syncTimers.get(workspaceId)
    if (existingTimer !== undefined) {
        clearTimeout(existingTimer)
    }

    const timer = setTimeout(() => {
        syncTimers.delete(workspaceId)
        if (useAuthStore.getState().isAuthenticated && isBrowserOnline()) {
            void flushSyncQueue(workspaceId)
        }
    }, delayMs)

    syncTimers.set(workspaceId, timer)
}

export function hasScheduledWorkspaceSync(workspaceId: string): boolean {
    return syncTimers.has(workspaceId)
}

export function cancelScheduledWorkspaceSync(workspaceId: string): void {
    const existingTimer = syncTimers.get(workspaceId)
    if (existingTimer !== undefined) {
        clearTimeout(existingTimer)
        syncTimers.delete(workspaceId)
    }
}

onWorkspaceDeleted((workspaceId) => {
    cancelScheduledWorkspaceSync(workspaceId)
})

export function cancelAllScheduledWorkspaceSyncs(): void {
    for (const timer of syncTimers.values()) {
        clearTimeout(timer)
    }
    syncTimers.clear()
}

export async function loadOpenConflicts(
    workspaceId: string
): Promise<ConflictResponse[]> {
    if (!useAuthStore.getState().isAuthenticated || !isBrowserOnline()) {
        return useSyncQueueStore.getState().conflictsByWorkspace[workspaceId] ?? []
    }

    const startedAuthEpoch = useAuthStore.getState().authEpoch
    const startedUserId = useAuthStore.getState().user?.id ?? null

    try {
        const page = await conflictsApi.list(workspaceId, 'OPEN', 0, 20)
        if (!isSameAuthContext(startedAuthEpoch, startedUserId)) {
            return []
        }
        useSyncQueueStore.getState().setConflicts(workspaceId, page.content)
        return page.content
    } catch {
        if (!isSameAuthContext(startedAuthEpoch, startedUserId)) {
            return []
        }
        return useSyncQueueStore.getState().conflictsByWorkspace[workspaceId] ?? []
    }
}

export class ConflictAlreadyResolvedError extends Error {
    resolvedConflict: ConflictResponse | null

    constructor(
        message: string,
        resolvedConflict: ConflictResponse | null = null
    ) {
        super(message)
        this.name = 'ConflictAlreadyResolvedError'
        this.resolvedConflict = resolvedConflict
    }
}

async function reconcileRemoteResolvedWorkspace(
    workspaceId: string,
    fallbackVersion: number,
    startedAuthEpoch: number,
    startedUserId: string | null,
    resolvedSnapshotIdHint?: string | null
): Promise<boolean> {
    let latestSnapshot = null
    try {
        latestSnapshot = await snapshotsApi.getLatest(workspaceId)
    } catch {
        // Fallback to hinted snapshot ID below
    }
    if (
        resolvedSnapshotIdHint &&
        (!latestSnapshot ||
            (latestSnapshot.serverVersion ?? 0) < fallbackVersion)
    ) {
        try {
            const hintedSnapshot = await snapshotsApi.getById(
                workspaceId,
                resolvedSnapshotIdHint
            )
            if (
                !latestSnapshot ||
                (hintedSnapshot.serverVersion ?? 0) >=
                    (latestSnapshot.serverVersion ?? 0)
            ) {
                latestSnapshot = hintedSnapshot
            }
        } catch {
            // Keep latestSnapshot or fall back to workspace metadata / default state
        }
    }

    let remoteWorkspace = null
    try {
        remoteWorkspace = await useWorkspaceStore
            .getState()
            .loadWorkspaceRemote(workspaceId)
    } catch {
        // Best-effort metadata refresh
    }

    if (!isSameAuthContext(startedAuthEpoch, startedUserId)) {
        return false
    }

    const queue = useSyncQueueStore.getState()
    queue.clearWorkspaceStateSync(workspaceId)

    const authoritativePayload: WorkspaceSnapshotPayload =
        latestSnapshot?.snapshotJson ?? {
            period: '6',
            notes: '',
            scrollY: 0,
        }
    const authoritativeVersion =
        latestSnapshot?.serverVersion ??
        remoteWorkspace?.currentServerVersion ??
        fallbackVersion

    useWorkspaceStateStore
        .getState()
        .applyResolvedConflictState(
            workspaceId,
            authoritativePayload,
            authoritativeVersion,
            latestSnapshot
        )
    useWorkspaceStateStore.getState().clearWorkspaceMergeDrafts(workspaceId)

    void useWorkspaceStateStore
        .getState()
        .fetchSnapshotsRemote(workspaceId, 0)
    void useWorkspaceStateStore
        .getState()
        .fetchRecoveryEventsRemote(workspaceId, 0)

    return true
}

export async function refreshOpenConflictsAndReconcile(
    workspaceId: string
): Promise<{
    openConflicts: ConflictResponse[]
    reconciledRemoteResolution: boolean
}> {
    if (!useAuthStore.getState().isAuthenticated || !isBrowserOnline()) {
        return {
            openConflicts:
                useSyncQueueStore.getState().conflictsByWorkspace[
                    workspaceId
                ] ?? [],
            reconciledRemoteResolution: false,
        }
    }

    const startedAuthEpoch = useAuthStore.getState().authEpoch
    const startedUserId = useAuthStore.getState().user?.id ?? null
    const queueState = useSyncQueueStore.getState()
    const hadOpenConflicts =
        (queueState.conflictsByWorkspace[workspaceId]?.length ?? 0) > 0 ||
        queueState.items.some(
            (item) =>
                item.workspaceId === workspaceId &&
                item.type === 'SYNC_STATE' &&
                item.status === 'conflict'
        )

    const openConflicts = await loadOpenConflicts(workspaceId)
    if (!isSameAuthContext(startedAuthEpoch, startedUserId)) {
        return { openConflicts: [], reconciledRemoteResolution: false }
    }

    if (hadOpenConflicts && openConflicts.length === 0) {
        const currentVersion =
            useWorkspaceStore
                .getState()
                .workspaces.find((w) => w.id === workspaceId)
                ?.currentServerVersion ?? 0
        const reconciled = await reconcileRemoteResolvedWorkspace(
            workspaceId,
            currentVersion,
            startedAuthEpoch,
            startedUserId
        )
        return {
            openConflicts,
            reconciledRemoteResolution: reconciled,
        }
    }

    return { openConflicts, reconciledRemoteResolution: false }
}

export async function resolveWorkspaceConflict(
    workspaceId: string,
    conflict: ConflictResponse,
    request: ResolveConflictRequest
): Promise<ConflictResponse> {
    const workspace = useWorkspaceStore
        .getState()
        .workspaces.find((w) => w.id === workspaceId)
    if (workspace && !canEditWorkspace(workspace.role)) {
        throw new Error('Viewers cannot resolve sync conflicts in this workspace.')
    }

    const startedAuthEpoch = useAuthStore.getState().authEpoch
    const startedUserId = useAuthStore.getState().user?.id ?? null

    let resolved: ConflictResponse
    try {
        resolved = await conflictsApi.resolve(
            workspaceId,
            conflict.id,
            request
        )
    } catch (err) {
        if (
            err instanceof ApiError &&
            err.status === 409 &&
            isSameAuthContext(startedAuthEpoch, startedUserId)
        ) {
            const openConflicts = await loadOpenConflicts(workspaceId)
            if (!isSameAuthContext(startedAuthEpoch, startedUserId)) {
                throw err
            }
            const stillOpen = openConflicts.some(
                (item) => item.id === conflict.id
            )
            if (!stillOpen) {
                let latestConflict: ConflictResponse | null = null
                try {
                    latestConflict = await conflictsApi.getById(
                        workspaceId,
                        conflict.id
                    )
                } catch {
                    // Best-effort lookup
                }

                if (openConflicts.length === 0) {
                    const reconciled =
                        await reconcileRemoteResolvedWorkspace(
                            workspaceId,
                            conflict.serverVersion,
                            startedAuthEpoch,
                            startedUserId,
                            latestConflict?.resolvedSnapshotId
                        )
                    if (!reconciled) {
                        throw err
                    }
                } else {
                    void useWorkspaceStateStore
                        .getState()
                        .fetchSnapshotsRemote(workspaceId, 0)
                    void useWorkspaceStateStore
                        .getState()
                        .fetchRecoveryEventsRemote(workspaceId, 0)
                }

                useWorkspaceStateStore.getState().clearMergeDraft(conflict.id)
                throw new ConflictAlreadyResolvedError(
                    'This conflict was already resolved on the server. Workspace synced to the latest server state.',
                    latestConflict
                )
            }
        }
        throw err
    }

    if (!isSameAuthContext(startedAuthEpoch, startedUserId)) {
        return resolved
    }

    let chosenPayload: WorkspaceSnapshotPayload =
        conflict.clientSnapshotJson ?? {}
    let nextVersion = conflict.serverVersion

    if (request.strategy === 'KEEP_SERVER') {
        chosenPayload = conflict.serverSnapshotJson ?? {
            period: '6',
            notes: '',
            scrollY: 0,
        }
        nextVersion = conflict.serverVersion
    } else if (request.strategy === 'MERGE' && request.mergedSnapshotJson) {
        chosenPayload = request.mergedSnapshotJson
        nextVersion = conflict.serverVersion + 1
    } else if (request.strategy === 'KEEP_CLIENT') {
        chosenPayload = conflict.clientSnapshotJson ?? {}
        nextVersion = conflict.serverVersion + 1
    }

    let fetchedResolvedSnapshot = null
    if (resolved.resolvedSnapshotId) {
        try {
            fetchedResolvedSnapshot = await snapshotsApi.getById(
                workspaceId,
                resolved.resolvedSnapshotId
            )
            nextVersion = fetchedResolvedSnapshot.serverVersion
            chosenPayload = fetchedResolvedSnapshot.snapshotJson
        } catch {
            // Fall back to locally computed payload and version
        }
    }

    if (request.strategy === 'KEEP_SERVER' && !fetchedResolvedSnapshot) {
        try {
            const latestServerSnapshot =
                await snapshotsApi.getLatest(workspaceId)
            fetchedResolvedSnapshot = latestServerSnapshot
            nextVersion = latestServerSnapshot.serverVersion
            chosenPayload = latestServerSnapshot.snapshotJson
        } catch {
            // Keep existing server snapshot / empty default fallback
        }
    }

    if (!isSameAuthContext(startedAuthEpoch, startedUserId)) {
        return resolved
    }

    useWorkspaceStateStore
        .getState()
        .applyResolvedConflictState(
            workspaceId,
            chosenPayload,
            nextVersion,
            fetchedResolvedSnapshot,
            conflict.id
        )

    const queue = useSyncQueueStore.getState()
    queue.removeConflict(workspaceId, conflict.id)
    queue.clearWorkspaceStateSync(workspaceId)

    return resolved
}

export function startAutoSyncListeners(): () => void {
    if (typeof window === 'undefined') {
        return () => undefined
    }

    const updateOnlineStateAfterHydration = (online: boolean) => {
        if (areRequiredStoresHydrated()) {
            useSyncQueueStore.getState().setOnline(online)
            return
        }
        void ensureStoresHydrated().then(() => {
            useSyncQueueStore.getState().setOnline(isBrowserOnline())
        })
    }

    const handleOnline = () => {
        updateOnlineStateAfterHydration(true)
        void flushSyncQueue()
    }

    const handleOffline = () => {
        updateOnlineStateAfterHydration(false)
    }

    const handleVisibility = () => {
        if (
            typeof document !== 'undefined' &&
            document.visibilityState === 'visible' &&
            isBrowserOnline()
        ) {
            void flushSyncQueue()
        }
    }

    window.addEventListener('online', handleOnline)
    window.addEventListener('offline', handleOffline)
    if (typeof document !== 'undefined') {
        document.addEventListener('visibilitychange', handleVisibility)
    }

    void ensureStoresHydrated().then(() => {
        const currentOnline = isBrowserOnline()
        if (useSyncQueueStore.getState().isOnline !== currentOnline) {
            useSyncQueueStore.getState().setOnline(currentOnline)
        }
        if (currentOnline) {
            void flushSyncQueue()
        }
    })

    return () => {
        window.removeEventListener('online', handleOnline)
        window.removeEventListener('offline', handleOffline)
        if (typeof document !== 'undefined') {
            document.removeEventListener('visibilitychange', handleVisibility)
        }
    }
}

export function resetSyncEngineForTests(): void {
    for (const timer of syncTimers.values()) {
        clearTimeout(timer)
    }
    syncTimers.clear()
    activeFlushPromise = null
    pendingReflushRequested = false
}

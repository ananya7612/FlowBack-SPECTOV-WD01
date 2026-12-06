import { create } from 'zustand'
import { persist, createJSONStorage } from 'zustand/middleware'
import {
    getActiveStorageScope,
    indexedDbStorage,
    runWithPersistenceSuppressed,
} from './indexedDbStorage'
import { useStorageStatusStore } from './storageStatusStore'
import type {
    ConflictResponse,
    WorkspaceSnapshotPayload,
} from '../api/types'

export const SYNC_QUEUE_STORAGE_KEY = 'flowback-sync-queue'

export type SyncQueueItemType =
    | 'CREATE_WORKSPACE'
    | 'CREATE_SNAPSHOT'
    | 'SYNC_STATE'

export type SyncQueueItemStatus = 'pending' | 'syncing' | 'failed' | 'conflict'

export interface QueuedWorkspacePayload {
    name: string
    description?: string
    dashboardId?: string
    clientSlug?: string
    schemaVersion?: number
}

export interface SyncQueueItem {
    id: string
    type: SyncQueueItemType
    workspaceId: string
    snapshotId?: string
    idempotencyKey?: string
    baseServerVersion?: number
    localRevision?: number
    schemaVersion?: number
    payload?: WorkspaceSnapshotPayload
    workspacePayload?: QueuedWorkspacePayload
    status: SyncQueueItemStatus
    attempts: number
    lastError: string | null
    createdAt: string
    updatedAt: string
}

interface SyncQueueState {
    items: SyncQueueItem[]
    conflictsByWorkspace: Record<string, ConflictResponse[] | undefined>
    isProcessing: boolean
    isOnline: boolean
    lastAutoSyncAt: string | null
    lastSyncError: string | null

    enqueueWorkspaceCreate: (
        workspaceId: string,
        workspacePayload: QueuedWorkspacePayload
    ) => void
    enqueueSnapshotCreate: (
        workspaceId: string,
        snapshotId: string,
        baseServerVersion?: number
    ) => void
    enqueueStateSync: (
        workspaceId: string,
        input: {
            baseServerVersion: number
            localRevision: number
            schemaVersion?: number
            payload: WorkspaceSnapshotPayload
        }
    ) => void
    updateQueuedStateBaseVersion: (
        workspaceId: string,
        baseServerVersion: number
    ) => void
    markItemStatus: (
        itemId: string,
        status: SyncQueueItemStatus,
        lastError?: string | null,
        incrementAttempts?: boolean
    ) => void
    removeItem: (itemId: string) => void
    removeSnapshotItem: (snapshotId: string) => void
    removeWorkspaceItems: (workspaceId: string) => void
    pruneOrphanedItems: (validWorkspaceIds: Set<string>) => void
    clearWorkspaceStateSync: (workspaceId: string) => void

    setConflicts: (workspaceId: string, conflicts: ConflictResponse[]) => void
    addConflict: (conflict: ConflictResponse) => void
    removeConflict: (workspaceId: string, conflictId: string) => void

    setProcessing: (processing: boolean) => void
    setOnline: (online: boolean) => void
    setSyncSummary: (summary: {
        lastAutoSyncAt?: string | null
        lastSyncError?: string | null
    }) => void
    resetForTests: () => void
    resetForAccountTransition: () => void
}

function detectInitialOnline(): boolean {
    if (typeof navigator === 'undefined') return true
    return navigator.onLine !== false
}

export const useSyncQueueStore = create<SyncQueueState>()(
    persist(
        (set) => ({
            items: [],
            conflictsByWorkspace: {},
            isProcessing: false,
            isOnline: detectInitialOnline(),
            lastAutoSyncAt: null,
            lastSyncError: null,

            enqueueWorkspaceCreate: (workspaceId, workspacePayload) => {
                const now = new Date().toISOString()
                set((state) => {
                    const existing = state.items.find(
                        (item) =>
                            item.type === 'CREATE_WORKSPACE' &&
                            item.workspaceId === workspaceId
                    )

                    if (existing) {
                        return {
                            items: state.items.map((item) =>
                                item.id === existing.id
                                    ? {
                                        ...item,
                                        workspacePayload,
                                        status: 'pending',
                                        lastError: null,
                                        updatedAt: now,
                                    }
                                    : item
                            ),
                        }
                    }

                    const created: SyncQueueItem = {
                        id: `ws-${workspaceId}`,
                        type: 'CREATE_WORKSPACE',
                        workspaceId,
                        workspacePayload,
                        status: 'pending',
                        attempts: 0,
                        lastError: null,
                        createdAt: now,
                        updatedAt: now,
                    }

                    return { items: [...state.items, created] }
                })
            },

            enqueueSnapshotCreate: (
                workspaceId,
                snapshotId,
                baseServerVersion
            ) => {
                const now = new Date().toISOString()

                set((state) => {
                    const existing = state.items.find(
                        (item) =>
                            item.type === 'CREATE_SNAPSHOT' &&
                            item.snapshotId === snapshotId
                    )

                    if (existing) {
                        return {
                            items: state.items.map((item) =>
                                item.id === existing.id
                                    ? {
                                        ...item,
                                        status: 'pending',
                                        lastError: null,
                                        updatedAt: now,
                                    }
                                    : item
                            ),
                        }
                    }

                    const created: SyncQueueItem = {
                        id: `snap-${snapshotId}`,
                        type: 'CREATE_SNAPSHOT',
                        workspaceId,
                        snapshotId,
                        baseServerVersion,
                        status: 'pending',
                        attempts: 0,
                        lastError: null,
                        createdAt: now,
                        updatedAt: now,
                    }

                    return { items: [...state.items, created] }
                })
            },

            enqueueStateSync: (workspaceId, input) => {
                const now = new Date().toISOString()
                const newKey = crypto.randomUUID()

                set((state) => {
                    const existing = state.items.find(
                        (item) =>
                            item.type === 'SYNC_STATE' &&
                            item.workspaceId === workspaceId
                    )

                    if (existing) {
                        const hasOpenConflicts =
                            (state.conflictsByWorkspace[workspaceId]?.length ??
                                0) > 0
                        const keepConflictStatus =
                            existing.status === 'conflict' && hasOpenConflicts

                        return {
                            items: state.items.map((item) =>
                                item.id === existing.id
                                    ? {
                                        ...item,
                                        idempotencyKey: newKey,
                                        baseServerVersion:
                                            keepConflictStatus
                                                ? existing.baseServerVersion
                                                : input.baseServerVersion,
                                        localRevision: input.localRevision,
                                        schemaVersion:
                                            input.schemaVersion ?? 1,
                                        payload: input.payload,
                                        status:
                                            keepConflictStatus
                                                ? 'conflict'
                                                : 'pending',
                                        lastError:
                                            keepConflictStatus
                                                ? existing.lastError
                                                : null,
                                        updatedAt: now,
                                    }
                                    : item
                            ),
                        }
                    }

                    const created: SyncQueueItem = {
                        id: `state-${workspaceId}`,
                        type: 'SYNC_STATE',
                        workspaceId,
                        idempotencyKey: newKey,
                        baseServerVersion: input.baseServerVersion,
                        localRevision: input.localRevision,
                        schemaVersion: input.schemaVersion ?? 1,
                        payload: input.payload,
                        status: 'pending',
                        attempts: 0,
                        lastError: null,
                        createdAt: now,
                        updatedAt: now,
                    }

                    return { items: [...state.items, created] }
                })
            },

            updateQueuedStateBaseVersion: (
                workspaceId,
                baseServerVersion
            ) => {
                set((state) => ({
                    items: state.items.map((item) =>
                        item.type === 'SYNC_STATE' &&
                            item.workspaceId === workspaceId
                            ? {
                                ...item,
                                baseServerVersion,
                                idempotencyKey: crypto.randomUUID(),
                                status:
                                    item.status === 'conflict'
                                        ? 'pending'
                                        : item.status,
                                lastError:
                                    item.status === 'conflict'
                                        ? null
                                        : item.lastError,
                                updatedAt: new Date().toISOString(),
                            }
                            : item
                    ),
                }))
            },

            markItemStatus: (
                itemId,
                status,
                lastError = null,
                incrementAttempts = false
            ) => {
                set((state) => ({
                    items: state.items.map((item) =>
                        item.id === itemId
                            ? {
                                ...item,
                                status,
                                lastError,
                                attempts: incrementAttempts
                                    ? item.attempts + 1
                                    : item.attempts,
                                updatedAt: new Date().toISOString(),
                            }
                            : item
                    ),
                }))
            },

            removeItem: (itemId) => {
                set((state) => ({
                    items: state.items.filter((item) => item.id !== itemId),
                }))
            },

            removeSnapshotItem: (snapshotId) => {
                set((state) => ({
                    items: state.items.filter(
                        (item) =>
                            !(
                                item.type === 'CREATE_SNAPSHOT' &&
                                item.snapshotId === snapshotId
                            )
                    ),
                }))
            },

            removeWorkspaceItems: (workspaceId) => {
                set((state) => {
                    const nextConflicts = { ...state.conflictsByWorkspace }
                    delete nextConflicts[workspaceId]

                    return {
                        items: state.items.filter(
                            (item) => item.workspaceId !== workspaceId
                        ),
                        conflictsByWorkspace: nextConflicts,
                    }
                })
            },

            pruneOrphanedItems: (validWorkspaceIds) => {
                set((state) => {
                    const nextItems = state.items.filter((item) =>
                        validWorkspaceIds.has(item.workspaceId)
                    )
                    const nextConflicts: Record<
                        string,
                        ConflictResponse[] | undefined
                    > = {}
                    let conflictsChanged = false
                    for (const [wsId, list] of Object.entries(
                        state.conflictsByWorkspace
                    )) {
                        if (validWorkspaceIds.has(wsId)) {
                            nextConflicts[wsId] = list
                        } else {
                            conflictsChanged = true
                        }
                    }

                    if (
                        nextItems.length === state.items.length &&
                        !conflictsChanged
                    ) {
                        return state
                    }

                    return {
                        items: nextItems,
                        conflictsByWorkspace: nextConflicts,
                    }
                })
            },

            clearWorkspaceStateSync: (workspaceId) => {
                set((state) => ({
                    items: state.items.filter(
                        (item) =>
                            !(
                                item.type === 'SYNC_STATE' &&
                                item.workspaceId === workspaceId
                            )
                    ),
                }))
            },

            setConflicts: (workspaceId, conflicts) => {
                set((state) => {
                    const openConflicts = conflicts.filter(
                        (c) => c.status === 'OPEN'
                    )

                    const nextItems =
                        openConflicts.length === 0
                            ? state.items.filter(
                                  (item) =>
                                      !(
                                          item.workspaceId === workspaceId &&
                                          item.type === 'SYNC_STATE' &&
                                          item.status === 'conflict'
                                      )
                              )
                            : state.items

                    return {
                        items: nextItems,
                        conflictsByWorkspace: {
                            ...state.conflictsByWorkspace,
                            [workspaceId]: openConflicts,
                        },
                    }
                })
            },

            addConflict: (conflict) => {
                set((state) => {
                    const current =
                        state.conflictsByWorkspace[conflict.workspaceId] ?? []

                    const exists = current.some((c) => c.id === conflict.id)

                    const nextList = exists
                        ? current.map((c) =>
                            c.id === conflict.id ? conflict : c
                        )
                        : [conflict, ...current]

                    return {
                        conflictsByWorkspace: {
                            ...state.conflictsByWorkspace,
                            [conflict.workspaceId]: nextList.filter(
                                (c) => c.status === 'OPEN'
                            ),
                        },
                    }
                })
            },

            removeConflict: (workspaceId, conflictId) => {
                set((state) => {
                    const current =
                        state.conflictsByWorkspace[workspaceId] ?? []

                    return {
                        conflictsByWorkspace: {
                            ...state.conflictsByWorkspace,
                            [workspaceId]: current.filter(
                                (c) => c.id !== conflictId
                            ),
                        },
                    }
                })
            },

            setProcessing: (processing) => {
                set((state) =>
                    state.isProcessing === processing
                        ? state
                        : { isProcessing: processing }
                )
            },

            setOnline: (online) => {
                set((state) =>
                    state.isOnline === online ? state : { isOnline: online }
                )
            },

            setSyncSummary: (summary) => {
                set((state) => ({
                    lastAutoSyncAt:
                        summary.lastAutoSyncAt !== undefined
                            ? summary.lastAutoSyncAt
                            : state.lastAutoSyncAt,
                    lastSyncError:
                        summary.lastSyncError !== undefined
                            ? summary.lastSyncError
                            : state.lastSyncError,
                }))
            },

            resetForTests: () => {
                set({
                    items: [],
                    conflictsByWorkspace: {},
                    isProcessing: false,
                    isOnline: true,
                    lastAutoSyncAt: null,
                    lastSyncError: null,
                })
            },

            resetForAccountTransition: () => {
                runWithPersistenceSuppressed(() => {
                    set((state) => ({
                        items: [],
                        conflictsByWorkspace: {},
                        isProcessing: false,
                        isOnline: state.isOnline,
                        lastAutoSyncAt: null,
                        lastSyncError: null,
                    }))
                })
            },
        }),
        {
            name: SYNC_QUEUE_STORAGE_KEY,
            storage: createJSONStorage(() => indexedDbStorage),
            partialize: (state) => ({
                items: state.items.map((item) => ({
                    ...item,
                    status:
                        item.status === 'syncing' ? 'pending' : item.status,
                })),
                conflictsByWorkspace: state.conflictsByWorkspace,
                lastAutoSyncAt: state.lastAutoSyncAt,
            }),
            onRehydrateStorage: () => {
                const capturedEpoch = getActiveStorageScope().epoch
                return (_state, error) => {
                    const message = error
                        ? error instanceof Error
                            ? error.message
                            : 'Failed to load offline sync queue from IndexedDB'
                        : null

                    useStorageStatusStore
                        .getState()
                        .markHydrated(
                            SYNC_QUEUE_STORAGE_KEY,
                            message,
                            capturedEpoch
                        )
                }
            },
        }
    )
)
import { create } from 'zustand'
import { persist, createJSONStorage } from 'zustand/middleware'
import {
    getActiveStorageScope,
    indexedDbStorage,
    runWithPersistenceSuppressed,
} from './indexedDbStorage'
import { useStorageStatusStore } from './storageStatusStore'
import { useSyncQueueStore } from './syncQueueStore'
import { useAuthStore } from './authStore'
import {
    clearAllDeletedWorkspaces,
    clearWorkspaceDeleted,
    emitWorkspaceCatalogSynced,
    emitWorkspaceDeleted,
    markWorkspaceDeleted,
} from './workspaceLifecycle'
import { workspacesApi } from '../api/workspaces'
import { ApiError } from '../api/client'
import type {
    CreateWorkspaceRequest,
    UpdateWorkspaceRequest,
    WorkspaceResponse,
    WorkspaceRole,
} from '../api/types'

export interface Workspace {
    id: string
    name: string
    description: string
    updatedAt: string
    isDemo?: boolean
    dashboardId?: string
    clientSlug?: string
    currentServerVersion?: number
    schemaVersion?: number
    role?: WorkspaceRole | string
    createdAt?: string
    syncStatus?: 'synced' | 'local-only' | 'pending'
}

export interface WorkspacePagination {
    page: number
    size: number
    totalElements: number
    totalPages: number
}

export const WORKSPACE_NAME_MAX_LENGTH = 80
export const CLIENT_SLUG_MAX_LENGTH = 100

function notifyWorkspaceDeleted(workspaceId: string): void {
    useSyncQueueStore.getState().removeWorkspaceItems(workspaceId)
    emitWorkspaceDeleted(workspaceId)
}

function notifyWorkspaceCatalogSynced(validWorkspaceIds: Set<string>): void {
    useSyncQueueStore.getState().pruneOrphanedItems(validWorkspaceIds)
    emitWorkspaceCatalogSynced(validWorkspaceIds)
}

export function canEditWorkspace(role?: string): boolean {
    if (role === undefined) return true
    const normalized = role.toUpperCase()
    return normalized === 'OWNER' || normalized === 'EDITOR'
}

export function canManageWorkspace(role?: string): boolean {
    if (role === undefined) return true
    return role.toUpperCase() === 'OWNER'
}

export function isGeneratedServerVersionDescription(
    description: string,
    dashboardId?: string
): boolean {
    const trimmed = description.trim()
    if (!trimmed) return false
    if (dashboardId) {
        const prefix = `${dashboardId} · Server v`
        if (trimmed.startsWith(prefix)) {
            return /^\d+$/.test(trimmed.slice(prefix.length))
        }
    }
    return /^.+ · Server v\d+$/.test(trimmed)
}

export function mapWorkspaceResponse(
    res: WorkspaceResponse,
    existing?: Workspace
): Workspace {
    const trimmedExistingDesc =
        existing && !existing.isDemo ? existing.description.trim() : ''
    const preserveExistingDescription =
        trimmedExistingDesc.length > 0 &&
        !isGeneratedServerVersionDescription(
            trimmedExistingDesc,
            existing?.dashboardId ?? res.dashboardId
        )
    const fallbackDescription = res.clientSlug
        ? `${res.dashboardId} · ${res.clientSlug}`
        : `${res.dashboardId} · Server v${res.currentServerVersion}`

    return {
        id: res.id,
        name: res.name,
        description: preserveExistingDescription
            ? trimmedExistingDesc
            : fallbackDescription,
        updatedAt: res.updatedAt,
        createdAt: res.createdAt,
        dashboardId: res.dashboardId,
        clientSlug: res.clientSlug,
        currentServerVersion: res.currentServerVersion,
        schemaVersion: res.schemaVersion,
        role: res.role,
        isDemo: false,
        syncStatus: 'synced',
    }
}

const DEMO_WORKSPACES: Workspace[] = [
    {
        id: '1',
        name: 'Quarterly Sales Analysis',
        description: 'Sales performance and revenue trends',
        updatedAt: 'Demo workspace',
        isDemo: true,
    },
    {
        id: '2',
        name: 'Customer Insights',
        description: 'Customer behaviour and engagement',
        updatedAt: 'Demo workspace',
        isDemo: true,
    },
    {
        id: '3',
        name: 'Regional Performance',
        description: 'Regional business analytics',
        updatedAt: 'Demo workspace',
        isDemo: true,
    },
]

export const WORKSPACES_STORAGE_KEY = 'flowback-workspaces'

export interface CreateWorkspaceRemoteResult {
    ok: boolean
    workspace?: Workspace
    offlineFallback?: boolean
    error?: string
}

interface WorkspaceState {
    workspaces: Workspace[]
    isLoadingRemote: boolean
    remoteError: string | null
    pagination: WorkspacePagination | null
    lastSyncedAt: string | null

    addWorkspace: (name: string, description: string) => string
    fetchWorkspaces: (page?: number, size?: number) => Promise<void>
    createWorkspaceRemote: (
        input: CreateWorkspaceRequest & { description?: string }
    ) => Promise<CreateWorkspaceRemoteResult>
    loadWorkspaceRemote: (workspaceId: string) => Promise<Workspace | null>
    updateWorkspaceRemote: (
        workspaceId: string,
        payload: UpdateWorkspaceRequest & { description?: string }
    ) => Promise<Workspace>
    deleteWorkspaceRemote: (workspaceId: string) => Promise<void>
    setWorkspaceServerVersion: (
        workspaceId: string,
        serverVersion: number,
        updatedAt?: string
    ) => void
    reconcileRemoteWorkspace: (response: WorkspaceResponse) => Workspace
    clearRemoteError: () => void
    resetToLocalEmpty: () => void
    resetForAccountTransition: () => void
}

export const useWorkspaceStore = create<WorkspaceState>()(
    persist(
        (set, get) => ({
            workspaces: DEMO_WORKSPACES,
            isLoadingRemote: false,
            remoteError: null,
            pagination: null,
            lastSyncedAt: null,

            clearRemoteError: () => {
                set({ remoteError: null })
            },

            resetToLocalEmpty: () => {
                clearAllDeletedWorkspaces()
                set({
                    workspaces: [],
                    isLoadingRemote: false,
                    remoteError: null,
                    pagination: null,
                    lastSyncedAt: null,
                })
            },

            resetForAccountTransition: () => {
                clearAllDeletedWorkspaces()
                runWithPersistenceSuppressed(() => {
                    set({
                        workspaces: [],
                        isLoadingRemote: false,
                        remoteError: null,
                        pagination: null,
                        lastSyncedAt: null,
                    })
                })
            },

            addWorkspace: (name, description) => {
                const id = crypto.randomUUID()

                set((state) => ({
                    workspaces: [
                        {
                            id,
                            name,
                            description,
                            updatedAt: new Date().toISOString(),
                            isDemo: false,
                            syncStatus: 'local-only',
                        },
                        ...state.workspaces,
                    ],
                }))

                return id
            },

            fetchWorkspaces: async (page = 0, size = 20) => {
                const startedAuthEpoch = useAuthStore.getState().authEpoch
                set({ isLoadingRemote: true, remoteError: null })
                try {
                    const response = await workspacesApi.list(page, size)
                    if (useAuthStore.getState().authEpoch !== startedAuthEpoch) {
                        return
                    }
                    const currentById = new Map(
                        get().workspaces.map((item) => [item.id, item])
                    )

                    const remoteMapped = response.content.map((item) =>
                        mapWorkspaceResponse(item, currentById.get(item.id))
                    )
                    const remoteIds = new Set(remoteMapped.map((item) => item.id))
                    for (const remoteId of remoteIds) {
                        clearWorkspaceDeleted(remoteId)
                    }

                    const queuedWsCreateIds = new Set(
                        useSyncQueueStore
                            .getState()
                            .items.filter(
                                (item) => item.type === 'CREATE_WORKSPACE'
                            )
                            .map((item) => item.workspaceId)
                    )

                    // Keep unsynced local-only non-demo workspaces when viewing page 0
                    const localPending =
                        page === 0
                            ? get().workspaces.filter(
                                  (item) =>
                                      !item.isDemo &&
                                      (item.syncStatus === 'pending' ||
                                          queuedWsCreateIds.has(item.id)) &&
                                      !remoteIds.has(item.id)
                              )
                            : []

                    const nextWorkspaces = [...localPending, ...remoteMapped]

                    if (page === 0 && response.totalPages <= 1) {
                        const validIds = new Set(
                            nextWorkspaces.map((item) => item.id)
                        )
                        for (const existing of get().workspaces) {
                            if (
                                !existing.isDemo &&
                                !validIds.has(existing.id)
                            ) {
                                markWorkspaceDeleted(existing.id)
                            }
                        }
                        notifyWorkspaceCatalogSynced(validIds)
                    }

                    set({
                        workspaces: nextWorkspaces,
                        isLoadingRemote: false,
                        remoteError: null,
                        pagination: {
                            page: response.page,
                            size: response.size,
                            totalElements: response.totalElements,
                            totalPages: response.totalPages,
                        },
                        lastSyncedAt: new Date().toISOString(),
                    })
                } catch (err) {
                    if (useAuthStore.getState().authEpoch !== startedAuthEpoch) {
                        return
                    }
                    const message =
                        err instanceof Error
                            ? err.message
                            : 'Failed to load workspaces from server.'
                    set((state) => ({
                        isLoadingRemote: false,
                        remoteError: message,
                        // Do not keep misleading demo workspaces when authenticated user queries backend
                        workspaces: state.workspaces.filter((w) => !w.isDemo),
                    }))
                }
            },

            createWorkspaceRemote: async (input) => {
                const startedAuthEpoch = useAuthStore.getState().authEpoch
                const trimmedName = input.name.trim()
                const trimmedDesc = input.description?.trim() ?? ''
                const trimmedClientSlug = input.clientSlug?.trim() ?? ''
                if (!trimmedName) {
                    const message = 'Workspace name is required.'
                    set({ remoteError: message })
                    return { ok: false, error: message }
                }
                if (trimmedClientSlug.length > CLIENT_SLUG_MAX_LENGTH) {
                    const message = `Client slug must not exceed ${CLIENT_SLUG_MAX_LENGTH} characters.`
                    set({ remoteError: message })
                    return { ok: false, error: message }
                }
                const localId = input.id ?? crypto.randomUUID()
                clearWorkspaceDeleted(localId)

                try {
                    const response = await workspacesApi.create({
                        id: localId,
                        name: trimmedName,
                        dashboardId: input.dashboardId?.trim() || undefined,
                        clientSlug: trimmedClientSlug || undefined,
                        schemaVersion: input.schemaVersion,
                    })

                    const mapped = mapWorkspaceResponse(response, {
                        id: response.id,
                        name: response.name,
                        description: trimmedDesc,
                        updatedAt: response.updatedAt,
                    })

                    if (useAuthStore.getState().authEpoch !== startedAuthEpoch) {
                        return { ok: true, workspace: mapped }
                    }

                    set((state) => ({
                        workspaces: [
                            mapped,
                            ...state.workspaces.filter(
                                (w) => !w.isDemo && w.id !== mapped.id
                            ),
                        ],
                        remoteError: null,
                        lastSyncedAt: new Date().toISOString(),
                    }))

                    return { ok: true, workspace: mapped }
                } catch (err) {
                    if (useAuthStore.getState().authEpoch !== startedAuthEpoch) {
                        return { ok: false, error: 'Session changed' }
                    }
                    if (err instanceof ApiError && err.isNetworkError) {
                        const fallbackWorkspace: Workspace = {
                            id: localId,
                            name: trimmedName,
                            description: trimmedDesc || 'Created offline',
                            dashboardId:
                                input.dashboardId?.trim() || 'sales-analytics',
                            clientSlug: trimmedClientSlug || undefined,
                            currentServerVersion: 0,
                            schemaVersion: input.schemaVersion ?? 1,
                            updatedAt: new Date().toISOString(),
                            isDemo: false,
                            role: 'OWNER',
                            syncStatus: 'pending',
                        }
                        useSyncQueueStore
                            .getState()
                            .enqueueWorkspaceCreate(localId, {
                                name: trimmedName,
                                description: trimmedDesc || undefined,
                                dashboardId: input.dashboardId?.trim() || undefined,
                                clientSlug: trimmedClientSlug || undefined,
                                schemaVersion: input.schemaVersion,
                            })
                        set((state) => ({
                            workspaces: [
                                fallbackWorkspace,
                                ...state.workspaces.filter((w) => !w.isDemo),
                            ],
                            remoteError:
                                'Server unreachable — workspace saved locally to IndexedDB.',
                        }))
                        return {
                            ok: true,
                            workspace: fallbackWorkspace,
                            offlineFallback: true,
                            error: err.message,
                        }
                    }

                    const message =
                        err instanceof Error
                            ? err.message
                            : 'Failed to create workspace.'
                    set({ remoteError: message })
                    return { ok: false, error: message }
                }
            },

            loadWorkspaceRemote: async (workspaceId) => {
                const startedAuthEpoch = useAuthStore.getState().authEpoch
                set({ isLoadingRemote: true, remoteError: null })
                try {
                    const response = await workspacesApi.getById(workspaceId)
                    if (useAuthStore.getState().authEpoch !== startedAuthEpoch) {
                        return null
                    }
                    const existing = get().workspaces.find(
                        (item) => item.id === workspaceId
                    )
                    const mapped = mapWorkspaceResponse(response, existing)

                    set((state) => {
                        const filtered = state.workspaces.filter(
                            (item) => item.id !== mapped.id && !item.isDemo
                        )
                        return {
                            workspaces: [mapped, ...filtered],
                            isLoadingRemote: false,
                            remoteError: null,
                            lastSyncedAt: new Date().toISOString(),
                        }
                    })

                    return mapped
                } catch (err) {
                    if (useAuthStore.getState().authEpoch !== startedAuthEpoch) {
                        return null
                    }
                    const message =
                        err instanceof Error
                            ? err.message
                            : 'Unable to load workspace details.'
                    set({ isLoadingRemote: false, remoteError: message })
                    return (
                        get().workspaces.find(
                            (item) => item.id === workspaceId
                        ) ?? null
                    )
                }
            },

            updateWorkspaceRemote: async (workspaceId, payload) => {
                const existingWorkspace = get().workspaces.find(
                    (item) => item.id === workspaceId
                )
                if (existingWorkspace && !canEditWorkspace(existingWorkspace.role)) {
                    throw new Error(
                        'Viewers cannot edit workspace details.'
                    )
                }

                const trimmedClientSlug = payload.clientSlug?.trim() ?? ''
                if (trimmedClientSlug.length > CLIENT_SLUG_MAX_LENGTH) {
                    throw new Error(
                        `Client slug must not exceed ${CLIENT_SLUG_MAX_LENGTH} characters.`
                    )
                }

                const startedAuthEpoch = useAuthStore.getState().authEpoch
                const response = await workspacesApi.update(workspaceId, {
                    name: payload.name.trim(),
                    dashboardId: payload.dashboardId?.trim() || undefined,
                    clientSlug: trimmedClientSlug || undefined,
                    schemaVersion: payload.schemaVersion,
                })

                const existing = get().workspaces.find(
                    (item) => item.id === workspaceId
                )
                const updated = mapWorkspaceResponse(
                    response,
                    existing
                        ? {
                              ...existing,
                              description:
                                  payload.description !== undefined
                                      ? payload.description
                                      : existing.description,
                          }
                        : undefined
                )

                if (useAuthStore.getState().authEpoch !== startedAuthEpoch) {
                    return updated
                }

                set((state) => ({
                    workspaces: state.workspaces.map((item) =>
                        item.id === workspaceId ? updated : item
                    ),
                    remoteError: null,
                    lastSyncedAt: new Date().toISOString(),
                }))

                return updated
            },

            deleteWorkspaceRemote: async (workspaceId) => {
                const existingWorkspace = get().workspaces.find(
                    (item) => item.id === workspaceId
                )
                if (existingWorkspace && !canManageWorkspace(existingWorkspace.role)) {
                    throw new Error(
                        'Only workspace owners can delete a workspace.'
                    )
                }

                const hasQueuedCreate = useSyncQueueStore
                    .getState()
                    .items.some(
                        (item) =>
                            item.type === 'CREATE_WORKSPACE' &&
                            item.workspaceId === workspaceId
                    )
                const isLocalOnlyOrPending =
                    existingWorkspace?.isDemo === true ||
                    existingWorkspace?.syncStatus === 'local-only' ||
                    existingWorkspace?.syncStatus === 'pending' ||
                    hasQueuedCreate

                const startedAuthEpoch = useAuthStore.getState().authEpoch
                if (!isLocalOnlyOrPending) {
                    await workspacesApi.remove(workspaceId)
                    if (useAuthStore.getState().authEpoch !== startedAuthEpoch) {
                        return
                    }
                }

                notifyWorkspaceDeleted(workspaceId)
                set((state) => {
                    const existedInList = state.workspaces.some(
                        (item) => item.id === workspaceId
                    )
                    return {
                        workspaces: state.workspaces.filter(
                            (item) => item.id !== workspaceId
                        ),
                        pagination:
                            state.pagination && existedInList
                                ? {
                                      ...state.pagination,
                                      totalElements: Math.max(
                                          0,
                                          state.pagination.totalElements - 1
                                      ),
                                  }
                                : state.pagination,
                        remoteError: null,
                        lastSyncedAt: isLocalOnlyOrPending
                            ? state.lastSyncedAt
                            : new Date().toISOString(),
                    }
                })
            },

            setWorkspaceServerVersion: (
                workspaceId,
                serverVersion,
                updatedAt
            ) => {
                set((state) => ({
                    workspaces: state.workspaces.map((item) => {
                        if (item.id !== workspaceId) return item
                        const currentVersion = item.currentServerVersion ?? 0
                        const nextVersion = Math.max(
                            currentVersion,
                            serverVersion
                        )
                        const nextDescription =
                            !item.isDemo &&
                            !item.clientSlug &&
                            item.dashboardId &&
                            isGeneratedServerVersionDescription(
                                item.description,
                                item.dashboardId
                            )
                                ? `${item.dashboardId} · Server v${nextVersion}`
                                : item.description
                        return {
                            ...item,
                            description: nextDescription,
                            currentServerVersion: nextVersion,
                            updatedAt:
                                serverVersion >= currentVersion && updatedAt
                                    ? updatedAt
                                    : item.updatedAt,
                            syncStatus:
                                item.syncStatus === 'local-only'
                                    ? 'local-only'
                                    : 'synced',
                        }
                    }),
                }))
            },

            reconcileRemoteWorkspace: (response) => {
                clearWorkspaceDeleted(response.id)
                const existing = get().workspaces.find(
                    (item) => item.id === response.id
                )
                const mapped = mapWorkspaceResponse(response, existing)
                set((state) => {
                    const exists = state.workspaces.some(
                        (item) => item.id === mapped.id
                    )
                    return {
                        workspaces: exists
                            ? state.workspaces.map((item) =>
                                  item.id === mapped.id ? mapped : item
                              )
                            : [mapped, ...state.workspaces.filter((w) => !w.isDemo)],
                        remoteError: null,
                        lastSyncedAt: new Date().toISOString(),
                    }
                })
                return mapped
            },
        }),
        {
            name: WORKSPACES_STORAGE_KEY,
            storage: createJSONStorage(() => indexedDbStorage),
            partialize: (state) => ({
                workspaces: state.workspaces,
            }),
            onRehydrateStorage: () => {
                const capturedEpoch = getActiveStorageScope().epoch
                return (_state, error) => {
                    const message = error
                        ? error instanceof Error
                            ? error.message
                            : 'Failed to hydrate workspaces from IndexedDB'
                        : null
                    useStorageStatusStore
                        .getState()
                        .markHydrated(
                            WORKSPACES_STORAGE_KEY,
                            message,
                            capturedEpoch
                        )
                }
            },
        }
    )
)

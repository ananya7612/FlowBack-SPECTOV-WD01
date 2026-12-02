import { create } from 'zustand'
import { persist, createJSONStorage } from 'zustand/middleware'
import { indexedDbStorage } from './indexedDbStorage'
import { useStorageStatusStore } from './storageStatusStore'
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

export function canEditWorkspace(role?: string): boolean {
    return role === undefined || role === 'OWNER' || role === 'EDITOR'
}

export function canManageWorkspace(role?: string): boolean {
    return role === undefined || role === 'OWNER'
}

export function mapWorkspaceResponse(
    res: WorkspaceResponse,
    existing?: Workspace
): Workspace {
    const existingDescription =
        existing && !existing.isDemo && existing.description.trim().length > 0
            ? existing.description
            : ''
    const fallbackDescription = res.clientSlug
        ? `${res.dashboardId} · ${res.clientSlug}`
        : `${res.dashboardId} · Server v${res.currentServerVersion}`

    return {
        id: res.id,
        name: res.name,
        description: existingDescription || fallbackDescription,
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
    clearRemoteError: () => void
    resetToLocalEmpty: () => void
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
                set({
                    workspaces: [],
                    isLoadingRemote: false,
                    remoteError: null,
                    pagination: null,
                    lastSyncedAt: null,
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
                set({ isLoadingRemote: true, remoteError: null })
                try {
                    const response = await workspacesApi.list(page, size)
                    const currentById = new Map(
                        get().workspaces.map((item) => [item.id, item])
                    )

                    const remoteMapped = response.content.map((item) =>
                        mapWorkspaceResponse(item, currentById.get(item.id))
                    )
                    const remoteIds = new Set(remoteMapped.map((item) => item.id))

                    // Keep unsynced local-only non-demo workspaces when viewing page 0
                    const localPending =
                        page === 0
                            ? get().workspaces.filter(
                                  (item) =>
                                      !item.isDemo &&
                                      item.syncStatus === 'pending' &&
                                      !remoteIds.has(item.id)
                              )
                            : []

                    set({
                        workspaces: [...localPending, ...remoteMapped],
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
                const trimmedName = input.name.trim()
                const trimmedDesc = input.description?.trim() ?? ''
                const localId = input.id ?? crypto.randomUUID()

                try {
                    const response = await workspacesApi.create({
                        id: localId,
                        name: trimmedName,
                        dashboardId: input.dashboardId?.trim() || undefined,
                        clientSlug: input.clientSlug?.trim() || undefined,
                        schemaVersion: input.schemaVersion,
                    })

                    const mapped = mapWorkspaceResponse(response, {
                        id: response.id,
                        name: response.name,
                        description: trimmedDesc,
                        updatedAt: response.updatedAt,
                    })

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
                    if (err instanceof ApiError && err.isNetworkError) {
                        const fallbackWorkspace: Workspace = {
                            id: localId,
                            name: trimmedName,
                            description: trimmedDesc || 'Created offline',
                            updatedAt: new Date().toISOString(),
                            isDemo: false,
                            role: 'OWNER',
                            syncStatus: 'pending',
                        }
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
                set({ isLoadingRemote: true, remoteError: null })
                try {
                    const response = await workspacesApi.getById(workspaceId)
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
                const response = await workspacesApi.update(workspaceId, {
                    name: payload.name.trim(),
                    dashboardId: payload.dashboardId?.trim() || undefined,
                    clientSlug: payload.clientSlug?.trim() || undefined,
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
                await workspacesApi.remove(workspaceId)
                set((state) => ({
                    workspaces: state.workspaces.filter(
                        (item) => item.id !== workspaceId
                    ),
                    remoteError: null,
                    lastSyncedAt: new Date().toISOString(),
                }))
            },

            setWorkspaceServerVersion: (
                workspaceId,
                serverVersion,
                updatedAt
            ) => {
                set((state) => ({
                    workspaces: state.workspaces.map((item) =>
                        item.id === workspaceId
                            ? {
                                  ...item,
                                  currentServerVersion: serverVersion,
                                  updatedAt: updatedAt ?? item.updatedAt,
                                  syncStatus: 'synced',
                              }
                            : item
                    ),
                }))
            },
        }),
        {
            name: WORKSPACES_STORAGE_KEY,
            storage: createJSONStorage(() => indexedDbStorage),
            partialize: (state) => ({
                workspaces: state.workspaces,
            }),
            onRehydrateStorage: () => (_state, error) => {
                const message = error
                    ? error instanceof Error
                        ? error.message
                        : 'Failed to hydrate workspaces from IndexedDB'
                    : null
                useStorageStatusStore
                    .getState()
                    .markHydrated(WORKSPACES_STORAGE_KEY, message)
            },
        }
    )
)

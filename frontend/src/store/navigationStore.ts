import { create } from 'zustand'
import { createJSONStorage, persist } from 'zustand/middleware'
import {
    getActiveStorageScope,
    indexedDbStorage,
    runWithPersistenceSuppressed,
} from './indexedDbStorage'
import { useStorageStatusStore } from './storageStatusStore'
import {
    isWorkspaceDeleted,
    onWorkspaceCatalogSynced,
    onWorkspaceDeleted,
} from './workspaceLifecycle'
import type { Workspace } from './workspaceStore'

export const NAVIGATION_STORAGE_KEY = 'flowback-navigation'

export const VALID_SIDEBAR_SECTIONS = [
    'Overview',
    'Workspaces',
    'Recovery Center',
    'Device Activity',
] as const

export type SidebarSectionName = (typeof VALID_SIDEBAR_SECTIONS)[number]

export interface CreateWorkspaceDraft {
    name: string
    description: string
    clientSlug: string
    updatedAt: string
}

export interface EditWorkspaceDraft {
    workspaceId: string
    name: string
    clientSlug: string
    description: string
    updatedAt: string
}

export interface ParsedWorkspaceRoute {
    route: string
    workspaceId: string | null
}

export function normalizeSidebarSection(value: unknown): SidebarSectionName {
    if (
        value === 'Overview' ||
        value === 'Workspaces' ||
        value === 'Recovery Center' ||
        value === 'Device Activity'
    ) {
        return value
    }
    return 'Overview'
}

export function normalizeDashboardPage(value: unknown): number {
    if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
        return Math.floor(value)
    }
    return 0
}

export function normalizeDashboardScrollY(value: unknown): number {
    if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
        return Math.round(value)
    }
    return 0
}

export function parseValidWorkspaceRoute(
    route: unknown
): ParsedWorkspaceRoute | null {
    if (typeof route !== 'string') return null
    const trimmed = route.trim()
    if (!trimmed) return null
    if (trimmed === '/') {
        return { route: '/', workspaceId: null }
    }
    const match = /^\/workspace\/([^/?#]+)$/.exec(trimmed)
    if (!match || !match[1]) {
        return null
    }
    try {
        const decodedId = decodeURIComponent(match[1]).trim()
        if (
            !decodedId ||
            decodedId === 'undefined' ||
            decodedId === 'null' ||
            decodedId.includes('/')
        ) {
            return null
        }
        return {
            route: `/workspace/${encodeURIComponent(decodedId)}`,
            workspaceId: decodedId,
        }
    } catch {
        return null
    }
}

export function hasNonEmptyCreateDraft(
    draft: CreateWorkspaceDraft | null | undefined
): boolean {
    if (!draft) return false
    return Boolean(
        draft.name.trim() || draft.description.trim() || draft.clientSlug.trim()
    )
}

export interface ResumableWorkspaceResult {
    workspace: Workspace
    route: string
    lastVisitedAt: string | null
}

export function resolveResumableWorkspace(params: {
    lastVisitedRoute: string | null
    lastWorkspaceId: string | null
    lastVisitedAt: string | null
    dismissedResumeWorkspaceId: string | null
    workspaces: Workspace[]
}): ResumableWorkspaceResult | null {
    const parsedFromRoute = parseValidWorkspaceRoute(params.lastVisitedRoute)
    const candidateId =
        parsedFromRoute?.workspaceId ??
        (typeof params.lastWorkspaceId === 'string' &&
        params.lastWorkspaceId.trim()
            ? params.lastWorkspaceId.trim()
            : null)

    if (!candidateId) return null
    if (params.dismissedResumeWorkspaceId === candidateId) return null
    if (isWorkspaceDeleted(candidateId)) return null

    const workspace = params.workspaces.find((item) => item.id === candidateId)
    if (!workspace) return null

    const validRoute = `/workspace/${encodeURIComponent(workspace.id)}`
    return {
        workspace,
        route: validRoute,
        lastVisitedAt: params.lastVisitedAt,
    }
}

interface NavigationState {
    lastVisitedRoute: string | null
    lastWorkspaceId: string | null
    lastVisitedAt: string | null
    dismissedResumeWorkspaceId: string | null
    dashboardSearchQuery: string
    dashboardPage: number
    dashboardScrollY: number
    activeSidebarSection: SidebarSectionName
    createWorkspaceDraft: CreateWorkspaceDraft | null
    editWorkspaceDrafts: Record<string, EditWorkspaceDraft | undefined>

    recordRouteVisit: (route: string) => void
    clearLastVisitedWorkspace: () => void
    dismissResumeBanner: (workspaceId: string) => void
    setDashboardSearchQuery: (query: string) => void
    setDashboardPage: (page: number) => void
    setDashboardScrollY: (scrollY: number) => void
    setActiveSidebarSection: (section: SidebarSectionName) => void
    setCreateWorkspaceDraft: (
        draft: Omit<CreateWorkspaceDraft, 'updatedAt'>
    ) => void
    clearCreateWorkspaceDraft: () => void
    setEditWorkspaceDraft: (
        workspaceId: string,
        draft: Omit<EditWorkspaceDraft, 'workspaceId' | 'updatedAt'>
    ) => void
    clearEditWorkspaceDraft: (workspaceId: string) => void
    pruneWorkspaceNavigation: (workspaceId: string) => void
    pruneOrphanedNavigation: (validWorkspaceIds: Set<string>) => void
    resetForAccountTransition: () => void
}

const DEFAULT_NAVIGATION_DATA = {
    lastVisitedRoute: null as string | null,
    lastWorkspaceId: null as string | null,
    lastVisitedAt: null as string | null,
    dismissedResumeWorkspaceId: null as string | null,
    dashboardSearchQuery: '',
    dashboardPage: 0,
    dashboardScrollY: 0,
    activeSidebarSection: 'Overview' as SidebarSectionName,
    createWorkspaceDraft: null as CreateWorkspaceDraft | null,
    editWorkspaceDrafts: {} as Record<string, EditWorkspaceDraft | undefined>,
}

export const useNavigationStore = create<NavigationState>()(
    persist(
        (set) => ({
            ...DEFAULT_NAVIGATION_DATA,

            recordRouteVisit: (route) => {
                const parsed = parseValidWorkspaceRoute(route)
                if (!parsed) return
                const now = new Date().toISOString()

                if (parsed.workspaceId) {
                    if (isWorkspaceDeleted(parsed.workspaceId)) {
                        return
                    }
                    set({
                        lastVisitedRoute: parsed.route,
                        lastWorkspaceId: parsed.workspaceId,
                        lastVisitedAt: now,
                        dismissedResumeWorkspaceId: null,
                    })
                    return
                }

                set({
                    lastVisitedRoute: '/',
                })
            },

            clearLastVisitedWorkspace: () => {
                set({
                    lastVisitedRoute: '/',
                    lastWorkspaceId: null,
                    lastVisitedAt: null,
                    dismissedResumeWorkspaceId: null,
                })
            },

            dismissResumeBanner: (workspaceId) => {
                if (!workspaceId) return
                set({
                    dismissedResumeWorkspaceId: workspaceId,
                })
            },

            setDashboardSearchQuery: (query) => {
                set((state) => {
                    const nextQuery = typeof query === 'string' ? query : ''
                    if (state.dashboardSearchQuery === nextQuery) {
                        return state
                    }
                    return {
                        dashboardSearchQuery: nextQuery,
                        dashboardPage: 0,
                    }
                })
            },

            setDashboardPage: (page) => {
                const normalized = normalizeDashboardPage(page)
                set((state) =>
                    state.dashboardPage === normalized
                        ? state
                        : { dashboardPage: normalized }
                )
            },

            setDashboardScrollY: (scrollY) => {
                const normalized = normalizeDashboardScrollY(scrollY)
                set((state) =>
                    state.dashboardScrollY === normalized
                        ? state
                        : { dashboardScrollY: normalized }
                )
            },

            setActiveSidebarSection: (section) => {
                const normalized = normalizeSidebarSection(section)
                set((state) =>
                    state.activeSidebarSection === normalized
                        ? state
                        : { activeSidebarSection: normalized }
                )
            },

            setCreateWorkspaceDraft: (draft) => {
                const name = typeof draft.name === 'string' ? draft.name : ''
                const description =
                    typeof draft.description === 'string'
                        ? draft.description
                        : ''
                const clientSlug =
                    typeof draft.clientSlug === 'string' ? draft.clientSlug : ''

                if (!name.trim() && !description.trim() && !clientSlug.trim()) {
                    set((state) =>
                        state.createWorkspaceDraft === null
                            ? state
                            : { createWorkspaceDraft: null }
                    )
                    return
                }

                set({
                    createWorkspaceDraft: {
                        name,
                        description,
                        clientSlug,
                        updatedAt: new Date().toISOString(),
                    },
                })
            },

            clearCreateWorkspaceDraft: () => {
                set((state) =>
                    state.createWorkspaceDraft === null
                        ? state
                        : { createWorkspaceDraft: null }
                )
            },

            setEditWorkspaceDraft: (workspaceId, draft) => {
                if (!workspaceId) return
                set((state) => ({
                    editWorkspaceDrafts: {
                        ...state.editWorkspaceDrafts,
                        [workspaceId]: {
                            workspaceId,
                            name:
                                typeof draft.name === 'string'
                                    ? draft.name
                                    : '',
                            clientSlug:
                                typeof draft.clientSlug === 'string'
                                    ? draft.clientSlug
                                    : '',
                            description:
                                typeof draft.description === 'string'
                                    ? draft.description
                                    : '',
                            updatedAt: new Date().toISOString(),
                        },
                    },
                }))
            },

            clearEditWorkspaceDraft: (workspaceId) => {
                if (!workspaceId) return
                set((state) => {
                    if (!state.editWorkspaceDrafts[workspaceId]) {
                        return state
                    }
                    const next = { ...state.editWorkspaceDrafts }
                    delete next[workspaceId]
                    return { editWorkspaceDrafts: next }
                })
            },

            pruneWorkspaceNavigation: (workspaceId) => {
                if (!workspaceId) return
                set((state) => {
                    let changed = false
                    const nextEditDrafts = { ...state.editWorkspaceDrafts }
                    if (nextEditDrafts[workspaceId]) {
                        delete nextEditDrafts[workspaceId]
                        changed = true
                    }

                    const parsedRoute = parseValidWorkspaceRoute(
                        state.lastVisitedRoute
                    )
                    const matchesLastWorkspace =
                        state.lastWorkspaceId === workspaceId ||
                        parsedRoute?.workspaceId === workspaceId

                    if (!changed && !matchesLastWorkspace) {
                        return state
                    }

                    return {
                        editWorkspaceDrafts: nextEditDrafts,
                        ...(matchesLastWorkspace
                            ? {
                                  lastVisitedRoute: '/',
                                  lastWorkspaceId: null,
                                  lastVisitedAt: null,
                                  dismissedResumeWorkspaceId: null,
                              }
                            : {}),
                    }
                })
            },

            pruneOrphanedNavigation: (validWorkspaceIds) => {
                set((state) => {
                    let changed = false
                    const nextEditDrafts: Record<
                        string,
                        EditWorkspaceDraft | undefined
                    > = {}
                    for (const [wsId, draft] of Object.entries(
                        state.editWorkspaceDrafts
                    )) {
                        if (draft && validWorkspaceIds.has(wsId)) {
                            nextEditDrafts[wsId] = draft
                        } else if (draft) {
                            changed = true
                        }
                    }

                    const parsedRoute = parseValidWorkspaceRoute(
                        state.lastVisitedRoute
                    )
                    const trackedId =
                        parsedRoute?.workspaceId ?? state.lastWorkspaceId
                    const shouldClearLastWorkspace =
                        trackedId !== null && !validWorkspaceIds.has(trackedId)

                    if (!changed && !shouldClearLastWorkspace) {
                        return state
                    }

                    return {
                        editWorkspaceDrafts: nextEditDrafts,
                        ...(shouldClearLastWorkspace
                            ? {
                                  lastVisitedRoute: '/',
                                  lastWorkspaceId: null,
                                  lastVisitedAt: null,
                                  dismissedResumeWorkspaceId: null,
                              }
                            : {}),
                    }
                })
            },

            resetForAccountTransition: () => {
                runWithPersistenceSuppressed(() => {
                    set({
                        ...DEFAULT_NAVIGATION_DATA,
                    })
                })
            },
        }),
        {
            name: NAVIGATION_STORAGE_KEY,
            storage: createJSONStorage(() => indexedDbStorage),
            partialize: (state) => ({
                lastVisitedRoute: state.lastVisitedRoute,
                lastWorkspaceId: state.lastWorkspaceId,
                lastVisitedAt: state.lastVisitedAt,
                dismissedResumeWorkspaceId: state.dismissedResumeWorkspaceId,
                dashboardSearchQuery: state.dashboardSearchQuery,
                dashboardPage: state.dashboardPage,
                dashboardScrollY: state.dashboardScrollY,
                activeSidebarSection: state.activeSidebarSection,
                createWorkspaceDraft: state.createWorkspaceDraft,
                editWorkspaceDrafts: state.editWorkspaceDrafts,
            }),
            onRehydrateStorage: () => {
                const capturedEpoch = getActiveStorageScope().epoch
                return (rehydratedState, error) => {
                    if (rehydratedState && !error) {
                        const validRoute = parseValidWorkspaceRoute(
                            rehydratedState.lastVisitedRoute
                        )
                        if (
                            rehydratedState.lastVisitedRoute !== null &&
                            !validRoute
                        ) {
                            useNavigationStore.setState({
                                lastVisitedRoute: '/',
                                lastWorkspaceId: null,
                                lastVisitedAt: null,
                            })
                        }
                    }
                    const message = error
                        ? error instanceof Error
                            ? error.message
                            : 'Failed to load navigation state from IndexedDB'
                        : null
                    useStorageStatusStore
                        .getState()
                        .markHydrated(NAVIGATION_STORAGE_KEY, message, capturedEpoch)
                }
            },
        }
    )
)

onWorkspaceDeleted((workspaceId) => {
    useNavigationStore.getState().pruneWorkspaceNavigation(workspaceId)
})

onWorkspaceCatalogSynced((validWorkspaceIds) => {
    useNavigationStore.getState().pruneOrphanedNavigation(validWorkspaceIds)
})

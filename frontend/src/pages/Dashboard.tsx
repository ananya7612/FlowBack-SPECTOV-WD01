import { useCallback, useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import {
    Plus,
    LayoutDashboard,
    Database,
    CloudUpload,
    History,
    X,
    AlertTriangle,
    RefreshCw,
    ArrowRight,
    RotateCcw,
} from 'lucide-react'

import Sidebar from '../components/layout/Sidebar'
import Topbar from '../components/layout/Topbar'
import StatCard from '../components/dashboard/StatCard'
import WorkspaceCard from '../components/dashboard/WorkspaceCard'
import ActivityTimeline from '../components/dashboard/ActivityTimeline'
import ActiveSessionsPanel from '../components/dashboard/ActiveSessionsPanel'
import SyncStatus, {
    type SyncIndicatorStatus,
} from '../components/common/SyncStatus'
import { ModalDialog } from '../components/common/ModalDialog'
import {
    CLIENT_SLUG_MAX_LENGTH,
    useWorkspaceStore,
    WORKSPACES_STORAGE_KEY,
    type Workspace,
} from '../store/workspaceStore'
import {
    STATE_ENGINE_STORAGE_KEY,
    useWorkspaceStateStore,
} from '../store/workspaceStateStore'
import {
    selectKeyStatus,
    useStorageStatusStore,
} from '../store/storageStatusStore'
import { useAuthStore } from '../store/authStore'
import {
    SYNC_QUEUE_STORAGE_KEY,
    useSyncQueueStore,
} from '../store/syncQueueStore'
import {
    hasNonEmptyCreateDraft,
    NAVIGATION_STORAGE_KEY,
    normalizeDashboardScrollY,
    resolveResumableWorkspace,
    useNavigationStore,
} from '../store/navigationStore'
import { isWorkspaceDeleted } from '../store/workspaceLifecycle'
import { flushSyncQueue } from '../services/syncEngine'

const PAGE_SIZE = 12
const DASHBOARD_SCROLL_THROTTLE_MS = 250

function selectLatestCloudWorkspace(workspaces: Workspace[]): Workspace | null {
    const synced = workspaces.filter(
        (workspace) =>
            !workspace.isDemo &&
            (workspace.currentServerVersion ?? 0) > 0 &&
            workspace.syncStatus !== 'local-only'
    )
    if (synced.length === 0) return null

    synced.sort((a, b) => {
        const aTime = Date.parse(a.updatedAt)
        const bTime = Date.parse(b.updatedAt)
        const timeDiff =
            (Number.isNaN(bTime) ? 0 : bTime) -
            (Number.isNaN(aTime) ? 0 : aTime)
        if (timeDiff !== 0) return timeDiff
        return (
            (b.currentServerVersion ?? 0) - (a.currentServerVersion ?? 0)
        )
    })

    return synced[0] ?? null
}

function Dashboard() {
    const navigate = useNavigate()
    const isAuthenticated = useAuthStore((state) => state.isAuthenticated)

    const workspaces = useWorkspaceStore((state) => state.workspaces)
    const isLoadingRemote = useWorkspaceStore((state) => state.isLoadingRemote)
    const remoteError = useWorkspaceStore((state) => state.remoteError)
    const pagination = useWorkspaceStore((state) => state.pagination)
    const addWorkspace = useWorkspaceStore((state) => state.addWorkspace)
    const fetchWorkspaces = useWorkspaceStore((state) => state.fetchWorkspaces)
    const createWorkspaceRemote = useWorkspaceStore(
        (state) => state.createWorkspaceRemote
    )
    const clearRemoteError = useWorkspaceStore(
        (state) => state.clearRemoteError
    )

    const workspacesStatus = useStorageStatusStore((state) =>
        selectKeyStatus(state, WORKSPACES_STORAGE_KEY)
    )
    const stateEngineStatus = useStorageStatusStore((state) =>
        selectKeyStatus(state, STATE_ENGINE_STORAGE_KEY)
    )
    const syncQueueStatus = useStorageStatusStore((state) =>
        selectKeyStatus(state, SYNC_QUEUE_STORAGE_KEY)
    )
    const navigationStatus = useStorageStatusStore((state) =>
        selectKeyStatus(state, NAVIGATION_STORAGE_KEY)
    )

    const snapshots = useWorkspaceStateStore((state) => state.snapshots)
    const sessions = useWorkspaceStateStore((state) => state.sessions)
    const recoveryCount = useWorkspaceStateStore(
        (state) => state.recoveryCount
    )

    const lastVisitedRoute = useNavigationStore(
        (state) => state.lastVisitedRoute
    )
    const lastWorkspaceId = useNavigationStore(
        (state) => state.lastWorkspaceId
    )
    const lastVisitedAt = useNavigationStore((state) => state.lastVisitedAt)
    const dismissedResumeWorkspaceId = useNavigationStore(
        (state) => state.dismissedResumeWorkspaceId
    )
    const searchQuery = useNavigationStore(
        (state) => state.dashboardSearchQuery
    )
    const page = useNavigationStore((state) => state.dashboardPage)
    const dashboardScrollY = useNavigationStore(
        (state) => state.dashboardScrollY
    )
    const createWorkspaceDraft = useNavigationStore(
        (state) => state.createWorkspaceDraft
    )
    const setSearchQuery = useNavigationStore(
        (state) => state.setDashboardSearchQuery
    )
    const setPage = useNavigationStore((state) => state.setDashboardPage)
    const setDashboardScrollY = useNavigationStore(
        (state) => state.setDashboardScrollY
    )
    const setCreateWorkspaceDraft = useNavigationStore(
        (state) => state.setCreateWorkspaceDraft
    )
    const clearCreateWorkspaceDraft = useNavigationStore(
        (state) => state.clearCreateWorkspaceDraft
    )
    const dismissResumeBanner = useNavigationStore(
        (state) => state.dismissResumeBanner
    )
    const clearLastVisitedWorkspace = useNavigationStore(
        (state) => state.clearLastVisitedWorkspace
    )

    const queueItems = useSyncQueueStore((state) => state.items)
    const conflictsByWorkspace = useSyncQueueStore(
        (state) => state.conflictsByWorkspace
    )
    const isProcessingQueue = useSyncQueueStore((state) => state.isProcessing)
    const isOnline = useSyncQueueStore((state) => state.isOnline)
    const lastSyncError = useSyncQueueStore((state) => state.lastSyncError)

    const [showModal, setShowModal] = useState(false)
    const [isMobileNavOpen, setIsMobileNavOpen] = useState(false)
    const [name, setName] = useState(() => createWorkspaceDraft?.name ?? '')
    const [description, setDescription] = useState(
        () => createWorkspaceDraft?.description ?? ''
    )
    const [clientSlug, setClientSlug] = useState(
        () => createWorkspaceDraft?.clientSlug ?? ''
    )
    const [createError, setCreateError] = useState<string | null>(null)
    const [isCreating, setIsCreating] = useState(false)
    const [offlineNotice, setOfflineNotice] = useState<string | null>(null)
    const [resumeNotice, setResumeNotice] = useState<string | null>(null)
    const [dismissedCloudWorkspaceId, setDismissedCloudWorkspaceId] = useState<
        string | null
    >(null)

    const pendingScrollRef = useRef<number | null>(null)
    const scrollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
    const scrollFrameRef = useRef<number | null>(null)
    const isProgrammaticScrollRef = useRef(false)
    const restoredScrollHydrationRef = useRef(false)

    const flushPendingScroll = useCallback(() => {
        if (scrollTimerRef.current !== null) {
            clearTimeout(scrollTimerRef.current)
            scrollTimerRef.current = null
        }
        if (pendingScrollRef.current !== null) {
            const nextY = pendingScrollRef.current
            pendingScrollRef.current = null
            setDashboardScrollY(nextY)
        }
    }, [setDashboardScrollY])

    useEffect(() => {
        if (!isAuthenticated) return
        void (async () => {
            if (isOnline) {
                await flushSyncQueue()
            }
            await fetchWorkspaces(page, PAGE_SIZE)
        })()
    }, [isAuthenticated, page, isOnline, fetchWorkspaces])

    // Clamp persisted dashboard page if total pages shrink
    useEffect(() => {
        if (!isAuthenticated || !pagination) return
        if (pagination.totalPages === 0 && page !== 0) {
            setPage(0)
        } else if (
            pagination.totalPages > 0 &&
            page >= pagination.totalPages
        ) {
            setPage(Math.max(0, pagination.totalPages - 1))
        }
    }, [isAuthenticated, pagination, page, setPage])

    // Restore dashboard viewport scroll once navigation state hydrates
    useEffect(() => {
        if (!navigationStatus.hasHydrated) {
            restoredScrollHydrationRef.current = false
            return
        }
        if (restoredScrollHydrationRef.current) return
        restoredScrollHydrationRef.current = true
        if (dashboardScrollY <= 0) return

        if (scrollFrameRef.current !== null) {
            cancelAnimationFrame(scrollFrameRef.current)
        }
        isProgrammaticScrollRef.current = true
        scrollFrameRef.current = requestAnimationFrame(() => {
            window.scrollTo(0, normalizeDashboardScrollY(dashboardScrollY))
            scrollFrameRef.current = requestAnimationFrame(() => {
                scrollFrameRef.current = null
                isProgrammaticScrollRef.current = false
            })
        })
    }, [navigationStatus.hasHydrated, dashboardScrollY])

    // Capture dashboard scroll position with throttling and flush on unload
    useEffect(() => {
        const handleScroll = () => {
            if (isProgrammaticScrollRef.current) return
            pendingScrollRef.current = normalizeDashboardScrollY(window.scrollY)
            if (scrollTimerRef.current === null) {
                scrollTimerRef.current = setTimeout(() => {
                    scrollTimerRef.current = null
                    if (pendingScrollRef.current !== null) {
                        const nextY = pendingScrollRef.current
                        pendingScrollRef.current = null
                        setDashboardScrollY(nextY)
                    }
                }, DASHBOARD_SCROLL_THROTTLE_MS)
            }
        }

        const handlePageHide = () => flushPendingScroll()
        window.addEventListener('scroll', handleScroll, { passive: true })
        window.addEventListener('pagehide', handlePageHide)
        return () => {
            window.removeEventListener('scroll', handleScroll)
            window.removeEventListener('pagehide', handlePageHide)
            if (scrollFrameRef.current !== null) {
                cancelAnimationFrame(scrollFrameRef.current)
                scrollFrameRef.current = null
            }
            isProgrammaticScrollRef.current = false
            flushPendingScroll()
        }
    }, [flushPendingScroll, setDashboardScrollY])

    const workspacesHydrated = workspacesStatus.hasHydrated
    const stateHydrated = stateEngineStatus.hasHydrated
    const storageError =
        workspacesStatus.error ??
        stateEngineStatus.error ??
        syncQueueStatus.error

    const visibleWorkspaces = searchQuery.trim()
        ? workspaces.filter((workspace) => {
              const query = searchQuery.trim().toLowerCase()
              return (
                  workspace.name.toLowerCase().includes(query) ||
                  workspace.description.toLowerCase().includes(query) ||
                  (workspace.clientSlug?.toLowerCase().includes(query) ?? false)
              )
          })
        : workspaces

    const demoCount = workspaces.filter((workspace) => workspace.isDemo).length
    const workspaceDescription = isAuthenticated
        ? pagination
            ? `${pagination.totalElements} accessible workspaces`
            : 'Synced workspaces'
        : demoCount > 0
          ? `${workspaces.length - demoCount} user · ${demoCount} demo`
          : 'Total workspaces'

    const queuedSnapshotIds = new Set(
        queueItems
            .filter((item) => item.type === 'CREATE_SNAPSHOT' && item.snapshotId)
            .map((item) => item.snapshotId as string)
    )
    const queuedWorkspaceCreateIds = new Set(
        queueItems
            .filter((item) => item.type === 'CREATE_WORKSPACE')
            .map((item) => item.workspaceId)
    )
    const queuedStateWorkspaceIds = new Set(
        queueItems
            .filter((item) => item.type === 'SYNC_STATE')
            .map((item) => item.workspaceId)
    )

    const unqueuedPendingSnapshots = snapshots.filter(
        (snapshot) =>
            snapshot.syncStatus === 'pending' &&
            !queuedSnapshotIds.has(snapshot.id)
    ).length
    const unqueuedPendingWorkspaces = workspaces.filter(
        (workspace) =>
            workspace.syncStatus === 'pending' &&
            !queuedWorkspaceCreateIds.has(workspace.id)
    ).length
    const unqueuedDirtySessions = Object.entries(sessions).filter(
        ([wsId, session]) =>
            session?.dirty === true && !queuedStateWorkspaceIds.has(wsId)
    ).length

    const totalPending =
        queueItems.length +
        unqueuedPendingSnapshots +
        unqueuedPendingWorkspaces +
        unqueuedDirtySessions

    const totalConflicts = Object.values(conflictsByWorkspace).reduce(
        (count, list) => count + (list?.length ?? 0),
        0
    )

    const pendingWorkspaceIds = new Set<string>([
        ...queueItems.map((item) => item.workspaceId),
        ...workspaces
            .filter((w) => w.syncStatus === 'pending')
            .map((w) => w.id),
        ...snapshots
            .filter((s) => s.syncStatus === 'pending')
            .map((s) => s.workspaceId),
        ...Object.entries(sessions)
            .filter(([, session]) => session?.dirty === true)
            .map(([wsId]) => wsId),
    ])

    let syncBadgeStatus: SyncIndicatorStatus = 'local'
    let syncBadgeMessage: string | undefined

    if (storageError) {
        syncBadgeStatus = 'error'
    } else if (isAuthenticated) {
        if (totalConflicts > 0) {
            syncBadgeStatus = 'error'
            syncBadgeMessage = `${totalConflicts} sync conflict${totalConflicts === 1 ? '' : 's'} require resolution`
        } else if (isProcessingQueue || isLoadingRemote) {
            syncBadgeStatus = 'syncing'
            syncBadgeMessage = 'Syncing with FlowBack server...'
        } else if (!isOnline) {
            syncBadgeStatus = totalPending > 0 ? 'pending' : 'local'
            syncBadgeMessage =
                totalPending > 0
                    ? `Offline — ${totalPending} change${totalPending === 1 ? '' : 's'} queued in IndexedDB`
                    : 'Offline — changes will queue locally in IndexedDB'
        } else if (remoteError || lastSyncError) {
            syncBadgeStatus = 'pending'
            syncBadgeMessage =
                totalPending > 0
                    ? `Server unreachable — ${totalPending} change${totalPending === 1 ? '' : 's'} queued in IndexedDB`
                    : 'Server unreachable — using local IndexedDB cache'
        } else if (totalPending > 0) {
            syncBadgeStatus = 'pending'
            syncBadgeMessage = `${totalPending} local change${totalPending === 1 ? '' : 's'} pending sync`
        } else {
            syncBadgeStatus = 'synced'
            syncBadgeMessage = 'Connected to FlowBack server & IndexedDB'
        }
    }

    const recentSnapshots = snapshots.slice(0, 4)
    const workspaceMap = new Map(
        workspaces.map((workspace) => [workspace.id, workspace.name])
    )

    async function handleCreate(e: React.FormEvent) {
        e.preventDefault()
        setCreateError(null)

        if (!name.trim()) {
            setCreateError('Workspace name is required.')
            return
        }

        const trimmedSlug = clientSlug.trim()
        if (trimmedSlug.length > CLIENT_SLUG_MAX_LENGTH) {
            setCreateError(
                `Client slug must not exceed ${CLIENT_SLUG_MAX_LENGTH} characters.`
            )
            return
        }

        if (!isAuthenticated) {
            addWorkspace(name.trim(), description.trim())
            clearCreateWorkspaceDraft()
            setName('')
            setDescription('')
            setClientSlug('')
            setShowModal(false)
            return
        }

        setIsCreating(true)
        const result = await createWorkspaceRemote({
            name: name.trim(),
            description: description.trim(),
            clientSlug: clientSlug.trim() || undefined,
        })
        setIsCreating(false)

        if (!result.ok) {
            setCreateError(result.error ?? 'Failed to create workspace.')
            return
        }

        if (result.offlineFallback) {
            setOfflineNotice(
                'Created workspace locally in IndexedDB while the server is unreachable.'
            )
        } else {
            setOfflineNotice(null)
        }

        clearCreateWorkspaceDraft()
        setName('')
        setDescription('')
        setClientSlug('')
        setShowModal(false)
    }

    const handleOpenCreateModal = () => {
        const latestDraft = useNavigationStore.getState().createWorkspaceDraft
        setName(latestDraft?.name ?? '')
        setDescription(latestDraft?.description ?? '')
        setClientSlug(latestDraft?.clientSlug ?? '')
        setCreateError(null)
        setShowModal(true)
    }

    const handleDiscardCreateDraft = () => {
        clearCreateWorkspaceDraft()
        setName('')
        setDescription('')
        setClientSlug('')
        setCreateError(null)
    }

    const resumableWorkspace = resolveResumableWorkspace({
        lastVisitedRoute,
        lastWorkspaceId,
        lastVisitedAt,
        dismissedResumeWorkspaceId,
        workspaces,
    })

    // Fall back cleanly if the previously tracked workspace was deleted or is absent from a complete catalog
    useEffect(() => {
        if (!navigationStatus.hasHydrated || !workspacesHydrated) return
        if (!lastWorkspaceId) return
        if (isWorkspaceDeleted(lastWorkspaceId)) {
            clearLastVisitedWorkspace()
            return
        }
        const canVerifyFullCatalog =
            !isAuthenticated ||
            (!isLoadingRemote && pagination !== null && pagination.totalPages <= 1)
        if (
            canVerifyFullCatalog &&
            !workspaces.some((w) => w.id === lastWorkspaceId)
        ) {
            clearLastVisitedWorkspace()
        }
    }, [
        navigationStatus.hasHydrated,
        workspacesHydrated,
        lastWorkspaceId,
        isAuthenticated,
        isLoadingRemote,
        pagination,
        workspaces,
        clearLastVisitedWorkspace,
    ])

    const handleResumeWorkspace = () => {
        if (!resumableWorkspace) return
        const currentWorkspaces = useWorkspaceStore.getState().workspaces
        const stillAccessible =
            !isWorkspaceDeleted(resumableWorkspace.workspace.id) &&
            currentWorkspaces.some(
                (w) => w.id === resumableWorkspace.workspace.id
            )
        if (!stillAccessible) {
            clearLastVisitedWorkspace()
            setResumeNotice(
                'The saved workspace is no longer available. Stayed on Dashboard.'
            )
            return
        }
        flushPendingScroll()
        navigate(resumableWorkspace.route)
    }

    const resumableSession = resumableWorkspace
        ? sessions[resumableWorkspace.workspace.id]
        : undefined
    const hasPendingCreateDraft = hasNonEmptyCreateDraft(createWorkspaceDraft)
    const latestCloudWorkspace = isAuthenticated
        ? selectLatestCloudWorkspace(workspaces)
        : null
    const showCloudRecoverySection =
        isAuthenticated &&
        !resumableWorkspace &&
        (!latestCloudWorkspace ||
            dismissedCloudWorkspaceId !== latestCloudWorkspace.id)

    const totalWorkspaceDisplayCount =
        isAuthenticated && pagination
            ? pagination.totalElements
            : workspaces.length

    return (
        <div className="flex min-h-screen overflow-x-hidden bg-slate-50">
            <Sidebar
                mobileOpen={isMobileNavOpen}
                onMobileClose={() => setIsMobileNavOpen(false)}
            />

            <main className="min-w-0 flex-1">
                <Topbar
                    searchQuery={searchQuery}
                    onSearchChange={setSearchQuery}
                    onOpenMobileMenu={() => setIsMobileNavOpen(true)}
                />

                <div className="space-y-8 p-4 sm:p-6 lg:p-8">
                    <section
                        id="overview-section"
                        className="flex flex-wrap items-center justify-between gap-4"
                    >
                        <div>
                            <h1 className="text-2xl font-bold text-slate-900">
                                Dashboard Overview
                            </h1>
                            <p className="mt-1 text-sm text-slate-600">
                                Manage your workspaces and recovery activity.
                            </p>
                        </div>

                        <div className="flex flex-wrap items-center gap-3">
                            {isAuthenticated && totalPending > 0 && (
                                <button
                                    type="button"
                                    onClick={() =>
                                        void flushSyncQueue().then(() =>
                                            fetchWorkspaces(page, PAGE_SIZE)
                                        )
                                    }
                                    disabled={isProcessingQueue || !isOnline}
                                    className="flex items-center gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3.5 py-2.5 text-sm font-medium text-amber-800 hover:bg-amber-100 disabled:opacity-60"
                                >
                                    <CloudUpload size={16} />
                                    {isProcessingQueue
                                        ? 'Syncing...'
                                        : 'Sync Now'}
                                </button>
                            )}

                            {isAuthenticated && (
                                <button
                                    type="button"
                                    onClick={() =>
                                        void (async () => {
                                            if (isOnline) {
                                                await flushSyncQueue()
                                            }
                                            await fetchWorkspaces(
                                                page,
                                                PAGE_SIZE
                                            )
                                        })()
                                    }
                                    disabled={
                                        isLoadingRemote || isProcessingQueue
                                    }
                                    className="flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-3.5 py-2.5 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60"
                                >
                                    <RefreshCw
                                        size={16}
                                        className={
                                            isLoadingRemote ||
                                            isProcessingQueue
                                                ? 'animate-spin'
                                                : ''
                                        }
                                    />
                                    Refresh
                                </button>
                            )}

                            <div className="flex items-center gap-2">
                                <button
                                    type="button"
                                    onClick={handleOpenCreateModal}
                                    className="flex items-center gap-2 rounded-lg bg-indigo-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-indigo-700"
                                >
                                    <Plus size={18} />
                                    New Workspace
                                </button>
                                {hasPendingCreateDraft && (
                                    <span className="rounded-full bg-amber-50 px-2.5 py-1 text-xs font-medium text-amber-800">
                                        Draft saved
                                    </span>
                                )}
                            </div>
                        </div>
                    </section>

                    {storageError && (
                        <div
                            role="alert"
                            className="flex items-center gap-2 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700"
                        >
                            <AlertTriangle size={16} />
                            <span>
                                IndexedDB warning: {storageError}. Changes may
                                not persist across reloads.
                            </span>
                        </div>
                    )}

                    {remoteError && (
                        <div
                            role="alert"
                            className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800"
                        >
                            <div className="flex items-center gap-2">
                                <AlertTriangle size={16} />
                                <span>{remoteError}</span>
                            </div>
                            <div className="flex items-center gap-2">
                                <button
                                    type="button"
                                    onClick={() =>
                                        void fetchWorkspaces(page, PAGE_SIZE)
                                    }
                                    className="rounded-md border border-amber-300 bg-white px-3 py-1 text-xs font-medium text-amber-800 hover:bg-amber-100"
                                >
                                    Retry
                                </button>
                                <button
                                    type="button"
                                    onClick={clearRemoteError}
                                    aria-label="Dismiss error"
                                    className="text-amber-700 hover:text-amber-900"
                                >
                                    <X size={16} />
                                </button>
                            </div>
                        </div>
                    )}

                    {offlineNotice && (
                        <div className="flex items-center justify-between gap-2 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
                            <span>{offlineNotice}</span>
                            <button
                                type="button"
                                onClick={() => setOfflineNotice(null)}
                                aria-label="Dismiss notice"
                            >
                                <X size={16} />
                            </button>
                        </div>
                    )}

                    <SyncStatus
                        status={syncBadgeStatus}
                        message={syncBadgeMessage}
                    />

                    {resumeNotice && (
                        <div className="flex items-center justify-between gap-2 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
                            <span>{resumeNotice}</span>
                            <button
                                type="button"
                                onClick={() => setResumeNotice(null)}
                                aria-label="Dismiss resume notice"
                            >
                                <X size={16} />
                            </button>
                        </div>
                    )}

                    {resumableWorkspace && (
                        <section
                            role="region"
                            aria-label="Resume where you left off"
                            className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-indigo-200 bg-white px-5 py-4 shadow-sm"
                        >
                            <div className="min-w-0 flex-1">
                                <div className="flex flex-wrap items-center gap-2">
                                    <span className="inline-flex items-center gap-1 rounded-full bg-indigo-50 px-2.5 py-0.5 text-xs font-semibold text-indigo-700">
                                        <RotateCcw size={12} aria-hidden="true" />
                                        Resume Where You Left Off
                                    </span>
                                    {resumableSession?.workflowStage && (
                                        <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-medium text-slate-700">
                                            Stage:{' '}
                                            {resumableSession.workflowStage}
                                        </span>
                                    )}
                                </div>
                                <p className="mt-1.5 truncate text-sm font-semibold text-slate-900">
                                    {resumableWorkspace.workspace.name}
                                </p>
                                <p className="text-xs text-slate-600">
                                    {resumableSession?.pendingAction?.label
                                        ? `Pending: ${resumableSession.pendingAction.label}`
                                        : resumableWorkspace.lastVisitedAt
                                          ? `Last visited ${new Date(resumableWorkspace.lastVisitedAt).toLocaleString()}`
                                          : 'Continue editing where you left off'}
                                </p>
                            </div>
                            <div className="flex flex-wrap items-center gap-2">
                                <button
                                    type="button"
                                    onClick={() =>
                                        dismissResumeBanner(
                                            resumableWorkspace.workspace.id
                                        )
                                    }
                                    className="rounded-lg border border-slate-200 px-3 py-2 text-xs font-medium text-slate-600 hover:bg-slate-50"
                                >
                                    Dismiss
                                </button>
                                <button
                                    type="button"
                                    onClick={handleResumeWorkspace}
                                    className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-indigo-700"
                                >
                                    Resume Workspace
                                    <ArrowRight size={14} aria-hidden="true" />
                                </button>
                            </div>
                        </section>
                    )}

                    {showCloudRecoverySection && (
                        <section
                            role="region"
                            aria-label="Continue from cloud"
                            className="rounded-xl border border-slate-200 bg-white px-5 py-4 shadow-sm"
                        >
                            {isLoadingRemote && !latestCloudWorkspace ? (
                                <p className="text-sm text-slate-500">
                                    Checking synced cloud workspaces...
                                </p>
                            ) : remoteError && !latestCloudWorkspace ? (
                                <div
                                    role="alert"
                                    className="flex flex-wrap items-center justify-between gap-3 text-sm text-amber-800"
                                >
                                    <span>
                                        Cloud recovery unavailable: {remoteError}
                                    </span>
                                    <button
                                        type="button"
                                        onClick={() =>
                                            void fetchWorkspaces(page, PAGE_SIZE)
                                        }
                                        className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-1.5 text-xs font-medium text-amber-900 hover:bg-amber-100"
                                    >
                                        Retry Cloud Recovery
                                    </button>
                                </div>
                            ) : !latestCloudWorkspace ? (
                                <p className="text-sm text-slate-600">
                                    No synced cloud workspaces yet — save and
                                    sync a snapshot on any workspace to resume
                                    from another device.
                                </p>
                            ) : (
                                <div className="flex flex-wrap items-center justify-between gap-4">
                                    <div className="min-w-0 flex-1">
                                        <div className="flex flex-wrap items-center gap-2">
                                            <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2.5 py-0.5 text-xs font-semibold text-emerald-700">
                                                <CloudUpload
                                                    size={12}
                                                    aria-hidden="true"
                                                />
                                                Continue from Cloud
                                            </span>
                                            <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-700">
                                                Server v
                                                {
                                                    latestCloudWorkspace.currentServerVersion
                                                }
                                            </span>
                                            {typeof latestCloudWorkspace.schemaVersion ===
                                                'number' && (
                                                <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-700">
                                                    Schema v
                                                    {
                                                        latestCloudWorkspace.schemaVersion
                                                    }
                                                </span>
                                            )}
                                        </div>
                                        <p className="mt-1.5 truncate text-sm font-semibold text-slate-900">
                                            {latestCloudWorkspace.name}
                                        </p>
                                        <p className="text-xs text-slate-600">
                                            Resumes latest synced server state (
                                            {new Date(
                                                latestCloudWorkspace.updatedAt
                                            ).toLocaleString()}
                                            ). Unsynced offline edits on other
                                            devices remain local until synced.
                                        </p>
                                    </div>
                                    <div className="flex flex-wrap items-center gap-2">
                                        <button
                                            type="button"
                                            onClick={() =>
                                                setDismissedCloudWorkspaceId(
                                                    latestCloudWorkspace.id
                                                )
                                            }
                                            className="rounded-lg border border-slate-200 px-3 py-2 text-xs font-medium text-slate-600 hover:bg-slate-50"
                                        >
                                            Dismiss
                                        </button>
                                        <button
                                            type="button"
                                            onClick={() => {
                                                flushPendingScroll()
                                                navigate(
                                                    `/workspace/${encodeURIComponent(latestCloudWorkspace.id)}`
                                                )
                                            }}
                                            className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-indigo-700"
                                        >
                                            Open Cloud Workspace
                                            <ArrowRight
                                                size={14}
                                                aria-hidden="true"
                                            />
                                        </button>
                                    </div>
                                </div>
                            )}
                        </section>
                    )}

                    {!isAuthenticated && demoCount > 0 && (
                        <div
                            role="note"
                            className="rounded-xl border border-indigo-200 bg-indigo-50/70 px-4 py-3 text-sm text-indigo-900"
                        >
                            <span className="font-semibold">Demo Mode:</span>{' '}
                            Demo-badged workspaces use sample analytics data and
                            persist notes, scroll positions, and snapshots
                            locally in IndexedDB.
                        </div>
                    )}

                    <section>
                        <h2 className="mb-4 text-lg font-semibold text-slate-900">
                            Workspace Statistics
                        </h2>

                        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
                            <StatCard
                                title="Workspaces"
                                value={
                                    workspacesHydrated || isAuthenticated
                                        ? String(
                                              totalWorkspaceDisplayCount
                                          ).padStart(2, '0')
                                        : '—'
                                }
                                description={workspaceDescription}
                                icon={LayoutDashboard}
                            />
                            <StatCard
                                title="Snapshots"
                                value={
                                    stateHydrated
                                        ? String(snapshots.length).padStart(
                                              2,
                                              '0'
                                          )
                                        : '—'
                                }
                                description={
                                    isAuthenticated
                                        ? 'Local & synced snapshots'
                                        : 'Saved local snapshots'
                                }
                                icon={Database}
                            />
                            <StatCard
                                title="Pending Sync"
                                value={
                                    isAuthenticated
                                        ? String(totalPending).padStart(2, '0')
                                        : 'N/A'
                                }
                                description={
                                    isAuthenticated
                                        ? totalPending === 0
                                            ? 'All changes synced'
                                            : 'Waiting for server sync'
                                        : 'Cloud sync not enabled'
                                }
                                icon={CloudUpload}
                            />
                            <StatCard
                                title="Recoveries"
                                value={
                                    stateHydrated
                                        ? String(recoveryCount).padStart(2, '0')
                                        : '—'
                                }
                                description="Snapshot restores"
                                icon={History}
                            />
                        </div>
                    </section>

                    <section id="workspaces-section">
                        <div className="mb-4 flex items-center justify-between gap-4">
                            <h2 className="text-lg font-semibold text-slate-900">
                                Recent Workspaces
                            </h2>
                            {pagination && pagination.totalPages > 1 && (
                                <div className="flex items-center gap-2 text-xs text-slate-600">
                                    <button
                                        type="button"
                                        disabled={page <= 0 || isLoadingRemote}
                                        onClick={() =>
                                            setPage(Math.max(0, page - 1))
                                        }
                                        className="rounded border border-slate-200 bg-white px-2.5 py-1 hover:bg-slate-50 disabled:opacity-50"
                                    >
                                        Previous
                                    </button>
                                    <span>
                                        Page {page + 1} of{' '}
                                        {pagination.totalPages}
                                    </span>
                                    <button
                                        type="button"
                                        disabled={
                                            page + 1 >= pagination.totalPages ||
                                            isLoadingRemote
                                        }
                                        onClick={() => setPage(page + 1)}
                                        className="rounded border border-slate-200 bg-white px-2.5 py-1 hover:bg-slate-50 disabled:opacity-50"
                                    >
                                        Next
                                    </button>
                                </div>
                            )}
                        </div>

                        {isLoadingRemote && visibleWorkspaces.length === 0 ? (
                            <div className="rounded-xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-500">
                                Loading workspaces from FlowBack server...
                            </div>
                        ) : visibleWorkspaces.length === 0 ? (
                            <div className="rounded-xl border border-dashed border-slate-300 bg-white p-8 text-center">
                                <p className="text-sm font-medium text-slate-700">
                                    {searchQuery.trim()
                                        ? 'No workspaces match your search.'
                                        : 'No workspaces yet.'}
                                </p>
                                <p className="mt-1 text-xs text-slate-500">
                                    {searchQuery.trim()
                                        ? 'Try clearing your search filter.'
                                        : 'Create your first workspace to begin tracking analytics and snapshots.'}
                                </p>
                            </div>
                        ) : (
                            <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
                                {visibleWorkspaces.map((workspace) => (
                                    <WorkspaceCard
                                        key={workspace.id}
                                        workspace={workspace}
                                        hasPendingSync={pendingWorkspaceIds.has(
                                            workspace.id
                                        )}
                                        openConflictCount={
                                            conflictsByWorkspace[workspace.id]
                                                ?.length ?? 0
                                        }
                                        onClick={() =>
                                            navigate(
                                                `/workspace/${workspace.id}`
                                            )
                                        }
                                    />
                                ))}
                            </div>
                        )}
                    </section>

                    <section
                        className="grid gap-6 lg:grid-cols-2"
                    >
                        <div id="activity-section" className="space-y-6">
                            <ActivityTimeline />
                            {isAuthenticated && <ActiveSessionsPanel />}
                        </div>

                        <div
                            id="recovery-section"
                            className="rounded-xl border border-slate-200 bg-white p-6"
                        >
                            <h2 className="font-semibold text-slate-900">
                                Recovery Center
                            </h2>

                            {!stateHydrated ? (
                                <p className="mt-2 text-sm text-slate-500">
                                    Loading saved snapshots...
                                </p>
                            ) : recentSnapshots.length === 0 ? (
                                <p className="mt-2 text-sm text-slate-500">
                                    Your saved workspace snapshots and recovery
                                    history will appear here.
                                </p>
                            ) : (
                                <div className="mt-4 space-y-3">
                                    {recentSnapshots.map((snapshot) => (
                                        <div
                                            key={snapshot.id}
                                            className="flex items-center justify-between gap-3 rounded-lg border border-slate-200 p-3"
                                        >
                                            <div className="min-w-0">
                                                <p className="truncate text-sm font-medium text-slate-800">
                                                    {workspaceMap.get(
                                                        snapshot.workspaceId
                                                    ) ?? 'Workspace'}
                                                </p>
                                                <p className="text-xs text-slate-500">
                                                    {snapshot.reason ===
                                                    'pre-restore'
                                                        ? 'Safety backup'
                                                        : snapshot.serverVersion
                                                          ? `Server v${snapshot.serverVersion}`
                                                          : 'Manual snapshot'}
                                                    {' · '}
                                                    {new Date(
                                                        snapshot.createdAt
                                                    ).toLocaleString()}
                                                </p>
                                            </div>
                                            <button
                                                type="button"
                                                onClick={() =>
                                                    navigate(
                                                        `/workspace/${snapshot.workspaceId}`
                                                    )
                                                }
                                                className="shrink-0 rounded-md border border-indigo-200 px-3 py-1.5 text-xs font-medium text-indigo-700 hover:bg-indigo-50"
                                            >
                                                Open
                                            </button>
                                        </div>
                                    ))}
                                </div>
                            )}
                        </div>
                    </section>
                </div>
            </main>

            <ModalDialog
                isOpen={showModal}
                onClose={() => setShowModal(false)}
                titleId="create-workspace-modal-title"
                disableClose={isCreating}
            >
                <form onSubmit={handleCreate}>
                    <div className="mb-6 flex items-center justify-between">
                        <h2
                            id="create-workspace-modal-title"
                            className="text-xl font-bold text-slate-900"
                        >
                            Create Workspace
                        </h2>
                        <button
                            type="button"
                            aria-label="Close modal"
                            onClick={() => setShowModal(false)}
                            className="rounded-lg p-1 text-slate-500 hover:bg-slate-100 hover:text-slate-800"
                        >
                            <X size={21} />
                        </button>
                    </div>

                    {createError && (
                        <div
                            id="create-workspace-error"
                            role="alert"
                            className="mb-4 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700"
                        >
                            {createError}
                        </div>
                    )}

                    {hasPendingCreateDraft && (
                        <div className="mb-4 flex items-center justify-between gap-2 rounded-lg border border-indigo-200 bg-indigo-50/70 px-3 py-2 text-xs text-indigo-900">
                            <span>Unfinished draft saved locally</span>
                            <button
                                type="button"
                                onClick={handleDiscardCreateDraft}
                                className="font-semibold text-indigo-700 hover:text-indigo-900"
                            >
                                Discard Draft
                            </button>
                        </div>
                    )}

                    <label
                        htmlFor="create-workspace-name"
                        className="mb-2 block text-sm font-medium text-slate-700"
                    >
                        Workspace name
                    </label>
                    <input
                        id="create-workspace-name"
                        value={name}
                        onChange={(e) => {
                            const nextName = e.target.value
                            setName(nextName)
                            setCreateWorkspaceDraft({
                                name: nextName,
                                description,
                                clientSlug,
                            })
                        }}
                        placeholder="e.g. Annual Sales Report"
                        required
                        maxLength={80}
                        aria-invalid={Boolean(createError)}
                        aria-describedby={
                            createError ? 'create-workspace-error' : undefined
                        }
                        className="mb-4 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20"
                    />

                    <label
                        htmlFor="create-workspace-description"
                        className="mb-2 block text-sm font-medium text-slate-700"
                    >
                        Description
                    </label>
                    <textarea
                        id="create-workspace-description"
                        value={description}
                        onChange={(e) => {
                            const nextDesc = e.target.value
                            setDescription(nextDesc)
                            setCreateWorkspaceDraft({
                                name,
                                description: nextDesc,
                                clientSlug,
                            })
                        }}
                        placeholder="Describe your workspace..."
                        maxLength={250}
                        rows={3}
                        className="mb-4 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20"
                    />

                    {isAuthenticated && (
                        <>
                            <label
                                htmlFor="create-client-slug"
                                className="mb-2 block text-sm font-medium text-slate-700"
                            >
                                Client slug{' '}
                                <span className="font-normal text-slate-500">
                                    (optional)
                                </span>
                            </label>
                            <input
                                id="create-client-slug"
                                value={clientSlug}
                                onChange={(e) => {
                                    const nextSlug = e.target.value
                                    setClientSlug(nextSlug)
                                    setCreateWorkspaceDraft({
                                        name,
                                        description,
                                        clientSlug: nextSlug,
                                    })
                                }}
                                placeholder="e.g. annual-sales-report"
                                maxLength={CLIENT_SLUG_MAX_LENGTH}
                                aria-invalid={Boolean(createError)}
                                aria-describedby={
                                    createError
                                        ? 'create-workspace-error'
                                        : undefined
                                }
                                className="mb-6 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20"
                            />
                        </>
                    )}

                    <div className="flex justify-end gap-3">
                        <button
                            type="button"
                            onClick={() => setShowModal(false)}
                            className="rounded-lg border border-slate-200 px-4 py-2 text-sm text-slate-700 hover:bg-slate-50"
                        >
                            Cancel
                        </button>
                        <button
                            type="submit"
                            disabled={isCreating}
                            className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-700 disabled:opacity-60"
                        >
                            {isCreating ? 'Creating...' : 'Create Workspace'}
                        </button>
                    </div>
                </form>
            </ModalDialog>
        </div>
    )
}

export default Dashboard

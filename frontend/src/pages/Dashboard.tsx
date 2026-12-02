import { useEffect, useState } from 'react'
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
} from 'lucide-react'

import Sidebar from '../components/layout/Sidebar'
import Topbar from '../components/layout/Topbar'
import StatCard from '../components/dashboard/StatCard'
import WorkspaceCard from '../components/dashboard/WorkspaceCard'
import ActivityTimeline from '../components/dashboard/ActivityTimeline'
import SyncStatus, {
    type SyncIndicatorStatus,
} from '../components/common/SyncStatus'
import {
    useWorkspaceStore,
    WORKSPACES_STORAGE_KEY,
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

const PAGE_SIZE = 12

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

    const snapshots = useWorkspaceStateStore((state) => state.snapshots)
    const recoveryCount = useWorkspaceStateStore(
        (state) => state.recoveryCount
    )

    const [showModal, setShowModal] = useState(false)
    const [name, setName] = useState('')
    const [description, setDescription] = useState('')
    const [clientSlug, setClientSlug] = useState('')
    const [createError, setCreateError] = useState<string | null>(null)
    const [isCreating, setIsCreating] = useState(false)
    const [offlineNotice, setOfflineNotice] = useState<string | null>(null)
    const [searchQuery, setSearchQuery] = useState('')
    const [page, setPage] = useState(0)

    useEffect(() => {
        if (!isAuthenticated) return
        void fetchWorkspaces(page, PAGE_SIZE)
    }, [isAuthenticated, page, fetchWorkspaces])

    const workspacesHydrated = workspacesStatus.hasHydrated
    const stateHydrated = stateEngineStatus.hasHydrated
    const storageError = workspacesStatus.error ?? stateEngineStatus.error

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

    const pendingSnapshotsCount = snapshots.filter(
        (snapshot) => snapshot.syncStatus === 'pending'
    ).length
    const pendingWorkspacesCount = workspaces.filter(
        (workspace) => workspace.syncStatus === 'pending'
    ).length
    const totalPending = pendingSnapshotsCount + pendingWorkspacesCount

    let syncBadgeStatus: SyncIndicatorStatus = 'local'
    let syncBadgeMessage: string | undefined

    if (storageError) {
        syncBadgeStatus = 'error'
    } else if (isAuthenticated) {
        if (isLoadingRemote) {
            syncBadgeStatus = 'syncing'
            syncBadgeMessage = 'Syncing with FlowBack server...'
        } else if (remoteError) {
            syncBadgeStatus = 'pending'
            syncBadgeMessage = 'Server unreachable — using local IndexedDB cache'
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

        if (!isAuthenticated) {
            addWorkspace(name.trim(), description.trim())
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

        setName('')
        setDescription('')
        setClientSlug('')
        setShowModal(false)
    }

    const totalWorkspaceDisplayCount =
        isAuthenticated && pagination
            ? pagination.totalElements
            : workspaces.length

    return (
        <div className="flex min-h-screen bg-slate-50">
            <Sidebar />

            <main className="min-w-0 flex-1">
                <Topbar
                    searchQuery={searchQuery}
                    onSearchChange={setSearchQuery}
                />

                <div className="space-y-8 p-6 lg:p-8">
                    <section
                        id="overview-section"
                        className="flex flex-wrap items-center justify-between gap-4"
                    >
                        <div>
                            <h1 className="text-2xl font-bold text-slate-900">
                                Dashboard Overview
                            </h1>
                            <p className="mt-1 text-sm text-slate-500">
                                Manage your workspaces and recovery activity.
                            </p>
                        </div>

                        <div className="flex items-center gap-3">
                            {isAuthenticated && (
                                <button
                                    type="button"
                                    onClick={() =>
                                        void fetchWorkspaces(page, PAGE_SIZE)
                                    }
                                    disabled={isLoadingRemote}
                                    className="flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-3.5 py-2.5 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60"
                                >
                                    <RefreshCw
                                        size={16}
                                        className={
                                            isLoadingRemote
                                                ? 'animate-spin'
                                                : ''
                                        }
                                    />
                                    Refresh
                                </button>
                            )}

                            <button
                                type="button"
                                onClick={() => {
                                    setCreateError(null)
                                    setShowModal(true)
                                }}
                                className="flex items-center gap-2 rounded-lg bg-indigo-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-indigo-700"
                            >
                                <Plus size={18} />
                                New Workspace
                            </button>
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
                                            setPage((p) => Math.max(0, p - 1))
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
                                        onClick={() => setPage((p) => p + 1)}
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
                        id="recovery-section"
                        className="grid gap-6 lg:grid-cols-2"
                    >
                        <ActivityTimeline />

                        <div className="rounded-xl border border-slate-200 bg-white p-6">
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
                                                <p className="text-xs text-slate-400">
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
                                                className="shrink-0 rounded-md border border-indigo-200 px-3 py-1.5 text-xs font-medium text-indigo-600 hover:bg-indigo-50"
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

            {showModal && (
                <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/40 p-4">
                    <form
                        onSubmit={handleCreate}
                        className="w-full max-w-md rounded-2xl bg-white p-6 shadow-xl"
                    >
                        <div className="mb-6 flex items-center justify-between">
                            <h2 className="text-xl font-bold text-slate-900">
                                Create Workspace
                            </h2>
                            <button
                                type="button"
                                aria-label="Close modal"
                                onClick={() => setShowModal(false)}
                            >
                                <X size={21} />
                            </button>
                        </div>

                        {createError && (
                            <div
                                role="alert"
                                className="mb-4 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700"
                            >
                                {createError}
                            </div>
                        )}

                        <label className="mb-2 block text-sm font-medium">
                            Workspace name
                        </label>
                        <input
                            value={name}
                            onChange={(e) => setName(e.target.value)}
                            placeholder="e.g. Annual Sales Report"
                            required
                            maxLength={80}
                            className="mb-4 w-full rounded-lg border border-slate-300 px-3 py-2 outline-none focus:border-indigo-500"
                        />

                        <label className="mb-2 block text-sm font-medium">
                            Description
                        </label>
                        <textarea
                            value={description}
                            onChange={(e) => setDescription(e.target.value)}
                            placeholder="Describe your workspace..."
                            maxLength={250}
                            rows={3}
                            className="mb-4 w-full rounded-lg border border-slate-300 px-3 py-2 outline-none focus:border-indigo-500"
                        />

                        {isAuthenticated && (
                            <>
                                <label className="mb-2 block text-sm font-medium">
                                    Client slug{' '}
                                    <span className="font-normal text-slate-400">
                                        (optional)
                                    </span>
                                </label>
                                <input
                                    value={clientSlug}
                                    onChange={(e) =>
                                        setClientSlug(e.target.value)
                                    }
                                    placeholder="e.g. annual-sales-report"
                                    maxLength={120}
                                    className="mb-6 w-full rounded-lg border border-slate-300 px-3 py-2 outline-none focus:border-indigo-500"
                                />
                            </>
                        )}

                        <div className="flex justify-end gap-3">
                            <button
                                type="button"
                                onClick={() => setShowModal(false)}
                                className="rounded-lg border px-4 py-2 text-sm"
                            >
                                Cancel
                            </button>
                            <button
                                type="submit"
                                disabled={isCreating}
                                className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white disabled:opacity-60"
                            >
                                {isCreating
                                    ? 'Creating...'
                                    : 'Create Workspace'}
                            </button>
                        </div>
                    </form>
                </div>
            )}
        </div>
    )
}

export default Dashboard

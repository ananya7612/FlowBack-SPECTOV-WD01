import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import {
    Plus,
    LayoutDashboard,
    Database,
    CloudUpload,
    History,
    X,
    AlertTriangle,
} from 'lucide-react'

import Sidebar from '../components/layout/Sidebar'
import Topbar from '../components/layout/Topbar'
import StatCard from '../components/dashboard/StatCard'
import WorkspaceCard from '../components/dashboard/WorkspaceCard'
import ActivityTimeline from '../components/dashboard/ActivityTimeline'
import SyncStatus from '../components/common/SyncStatus'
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

function Dashboard() {
    const navigate = useNavigate()
    const workspaces = useWorkspaceStore((state) => state.workspaces)
    const addWorkspace = useWorkspaceStore((state) => state.addWorkspace)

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

    const workspacesHydrated = workspacesStatus.hasHydrated
    const stateHydrated = stateEngineStatus.hasHydrated
    const storageError = workspacesStatus.error ?? stateEngineStatus.error

    const demoCount = workspaces.filter((workspace) => workspace.isDemo).length
    const workspaceDescription =
        demoCount > 0
            ? `${workspaces.length - demoCount} user · ${demoCount} demo`
            : 'Total workspaces'

    const recentSnapshots = snapshots.slice(0, 4)
    const workspaceMap = new Map(
        workspaces.map((workspace) => [workspace.id, workspace.name])
    )

    function handleCreate(e: React.FormEvent) {
        e.preventDefault()

        if (!name.trim()) return

        addWorkspace(name.trim(), description.trim())
        setName('')
        setDescription('')
        setShowModal(false)
    }

    return (
        <div className="flex min-h-screen bg-slate-50">
            <Sidebar />

            <main className="min-w-0 flex-1">
                <Topbar />

                <div className="space-y-8 p-6 lg:p-8">
                    <section className="flex flex-wrap items-center justify-between gap-4">
                        <div>
                            <h1 className="text-2xl font-bold text-slate-900">
                                Dashboard Overview
                            </h1>
                            <p className="mt-1 text-sm text-slate-500">
                                Manage your workspaces and recovery activity.
                            </p>
                        </div>

                        <button
                            onClick={() => setShowModal(true)}
                            className="flex items-center gap-2 rounded-lg bg-indigo-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-indigo-700"
                        >
                            <Plus size={18} />
                            New Workspace
                        </button>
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

                    <SyncStatus status={storageError ? 'error' : 'local'} />

                    <section>
                        <h2 className="mb-4 text-lg font-semibold text-slate-900">
                            Workspace Statistics
                        </h2>

                        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
                            <StatCard
                                title="Workspaces"
                                value={
                                    workspacesHydrated
                                        ? String(workspaces.length).padStart(
                                              2,
                                              '0'
                                          )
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
                                description="Saved local snapshots"
                                icon={Database}
                            />
                            <StatCard
                                title="Pending Sync"
                                value="N/A"
                                description="Cloud sync not enabled"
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

                    <section>
                        <h2 className="mb-4 text-lg font-semibold text-slate-900">
                            Recent Workspaces
                        </h2>

                        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
                            {workspaces.map((workspace) => (
                                <WorkspaceCard
                                    key={workspace.id}
                                    workspace={workspace}
                                    onClick={() =>
                                        navigate(`/workspace/${workspace.id}`)
                                    }
                                />
                            ))}
                        </div>
                    </section>

                    <section className="grid gap-6 lg:grid-cols-2">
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
                                                        : 'Manual snapshot'}
                                                    {' · '}
                                                    {new Date(
                                                        snapshot.createdAt
                                                    ).toLocaleString()}
                                                </p>
                                            </div>
                                            <button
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
                            className="mb-6 w-full rounded-lg border border-slate-300 px-3 py-2 outline-none focus:border-indigo-500"
                        />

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
                                className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white"
                            >
                                Create Workspace
                            </button>
                        </div>
                    </form>
                </div>
            )}
        </div>
    )
}

export default Dashboard

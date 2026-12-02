import { useCallback, useEffect, useRef, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import {
    ArrowLeft,
    Save,
    TrendingUp,
    ShoppingCart,
    DollarSign,
    Users,
    StickyNote,
    Camera,
    AlertTriangle,
    Pencil,
    Trash2,
    RefreshCw,
    Eye,
    Search,
    X,
} from 'lucide-react'

import {
    ResponsiveContainer,
    LineChart,
    Line,
    XAxis,
    YAxis,
    CartesianGrid,
    Tooltip,
} from 'recharts'

import {
    canEditWorkspace,
    canManageWorkspace,
    useWorkspaceStore,
    WORKSPACES_STORAGE_KEY,
    type Workspace,
} from '../store/workspaceStore'
import {
    normalizePeriod,
    normalizeScrollY,
    STATE_ENGINE_STORAGE_KEY,
    useWorkspaceStateStore,
    type WorkspaceSession,
    type WorkspaceSnapshot,
} from '../store/workspaceStateStore'
import {
    selectKeyStatus,
    useStorageStatusStore,
} from '../store/storageStatusStore'
import { useAuthStore } from '../store/authStore'

const NOTES_DEBOUNCE_MS = 450
const SCROLL_THROTTLE_MS = 250

const monthlyData = [
    { month: 'Jan', revenue: 32000, orders: 420 },
    { month: 'Feb', revenue: 38000, orders: 480 },
    { month: 'Mar', revenue: 35000, orders: 450 },
    { month: 'Apr', revenue: 48000, orders: 590 },
    { month: 'May', revenue: 56000, orders: 680 },
    { month: 'Jun', revenue: 64000, orders: 760 },
    { month: 'Jul', revenue: 59000, orders: 710 },
    { month: 'Aug', revenue: 72000, orders: 850 },
    { month: 'Sep', revenue: 68000, orders: 820 },
    { month: 'Oct', revenue: 85000, orders: 980 },
    { month: 'Nov', revenue: 92000, orders: 1100 },
    { month: 'Dec', revenue: 105000, orders: 1250 },
]

const sales = [
    { region: 'North', revenue: '$42,500', growth: '+12.5%' },
    { region: 'South', revenue: '$38,200', growth: '+9.8%' },
    { region: 'East', revenue: '$27,800', growth: '+7.2%' },
    { region: 'West', revenue: '$19,950', growth: '+5.4%' },
]

type ActionNotice =
    | { type: 'snapshot'; message: string }
    | { type: 'restored'; message: string }
    | { type: 'warning'; message: string }
    | { type: 'error'; message: string }
    | null

interface WorkspaceEditorProps {
    id: string
    workspace: Workspace
}

function WorkspaceEditor({ id, workspace }: WorkspaceEditorProps) {
    const navigate = useNavigate()
    const isAuthenticated = useAuthStore((state) => state.isAuthenticated)

    const session = useWorkspaceStateStore((state) => state.sessions[id])
    const isLoadingSnapshots = useWorkspaceStateStore(
        (state) => state.isLoadingSnapshots
    )
    const snapshotSyncError = useWorkspaceStateStore(
        (state) => state.snapshotSyncError
    )
    const storageStatus = useStorageStatusStore((state) =>
        selectKeyStatus(state, STATE_ENGINE_STORAGE_KEY)
    )

    const ensureSession = useWorkspaceStateStore((state) => state.ensureSession)
    const updateSession = useWorkspaceStateStore((state) => state.updateSession)
    const createSnapshot = useWorkspaceStateStore(
        (state) => state.createSnapshot
    )
    const restoreSnapshot = useWorkspaceStateStore(
        (state) => state.restoreSnapshot
    )
    const fetchSnapshotsRemote = useWorkspaceStateStore(
        (state) => state.fetchSnapshotsRemote
    )
    const createSnapshotRemote = useWorkspaceStateStore(
        (state) => state.createSnapshotRemote
    )
    const retryPendingSnapshotSync = useWorkspaceStateStore(
        (state) => state.retryPendingSnapshotSync
    )
    const fetchSnapshotByIdRemote = useWorkspaceStateStore(
        (state) => state.fetchSnapshotByIdRemote
    )
    const fetchSnapshotByVersionRemote = useWorkspaceStateStore(
        (state) => state.fetchSnapshotByVersionRemote
    )
    const restoreSnapshotRemote = useWorkspaceStateStore(
        (state) => state.restoreSnapshotRemote
    )

    const updateWorkspaceRemote = useWorkspaceStore(
        (state) => state.updateWorkspaceRemote
    )
    const deleteWorkspaceRemote = useWorkspaceStore(
        (state) => state.deleteWorkspaceRemote
    )

    // Subscribe to the stable snapshots array and filter outside selector
    const allSnapshots = useWorkspaceStateStore((state) => state.snapshots)
    const snapshots = allSnapshots.filter((item) => item.workspaceId === id)

    const canEdit = canEditWorkspace(workspace.role)
    const canManage = canManageWorkspace(workspace.role)

    const [localNotes, setLocalNotes] = useState(() => session?.notes ?? '')
    const [hasPendingChanges, setHasPendingChanges] = useState(false)
    const [actionNotice, setActionNotice] = useState<ActionNotice>(null)
    const [isSavingSnapshot, setIsSavingSnapshot] = useState(false)
    const [retryingSnapshotId, setRetryingSnapshotId] = useState<string | null>(
        null
    )

    // Edit workspace modal state
    const [showEditModal, setShowEditModal] = useState(false)
    const [editName, setEditName] = useState(workspace.name)
    const [editClientSlug, setEditClientSlug] = useState(
        workspace.clientSlug ?? ''
    )
    const [editDescription, setEditDescription] = useState(
        workspace.description
    )
    const [editError, setEditError] = useState<string | null>(null)
    const [isUpdatingWorkspace, setIsUpdatingWorkspace] = useState(false)

    // Delete confirmation modal state
    const [showDeleteConfirm, setShowDeleteConfirm] = useState(false)
    const [deleteError, setDeleteError] = useState<string | null>(null)
    const [isDeletingWorkspace, setIsDeletingWorkspace] = useState(false)

    // Snapshot inspection & version lookup
    const [versionInput, setVersionInput] = useState('')
    const [isLookingUpVersion, setIsLookingUpVersion] = useState(false)
    const [inspectedSnapshot, setInspectedSnapshot] =
        useState<WorkspaceSnapshot | null>(null)

    const pendingNotesRef = useRef<string | null>(null)
    const pendingScrollRef = useRef<number | null>(null)
    const notesTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
    const scrollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
    const isProgrammaticScrollRef = useRef(false)
    const scrollFrameRef = useRef<number | null>(null)
    const hasSyncedNotesFromRemoteRef = useRef(false)

    const period = normalizePeriod(session?.period)
    const persistenceStatus = storageStatus.writeStatus
    const persistenceError = storageStatus.error

    const clearTimers = useCallback(() => {
        if (notesTimerRef.current !== null) {
            clearTimeout(notesTimerRef.current)
            notesTimerRef.current = null
        }
        if (scrollTimerRef.current !== null) {
            clearTimeout(scrollTimerRef.current)
            scrollTimerRef.current = null
        }
    }, [])

    const restoreViewportScroll = useCallback((targetY: number) => {
        if (scrollFrameRef.current !== null) {
            cancelAnimationFrame(scrollFrameRef.current)
        }
        isProgrammaticScrollRef.current = true
        scrollFrameRef.current = requestAnimationFrame(() => {
            window.scrollTo(0, normalizeScrollY(targetY))
            scrollFrameRef.current = requestAnimationFrame(() => {
                scrollFrameRef.current = null
                isProgrammaticScrollRef.current = false
            })
        })
    }, [])

    const flushPendingChanges = useCallback(() => {
        clearTimers()

        const changes: Partial<WorkspaceSession> = {}
        let hasChanges = false

        if (pendingNotesRef.current !== null) {
            changes.notes = pendingNotesRef.current
            pendingNotesRef.current = null
            hasChanges = true
        }

        if (pendingScrollRef.current !== null) {
            changes.scrollY = pendingScrollRef.current
            pendingScrollRef.current = null
            hasChanges = true
        }

        if (hasChanges) {
            updateSession(id, changes)
        }
        setHasPendingChanges(false)
    }, [id, clearTimers, updateSession])

    // Initialize session and restore scroll position once after hydration
    useEffect(() => {
        const currentSession = useWorkspaceStateStore.getState().sessions[id]
        if (!currentSession) {
            ensureSession(id)
            restoreViewportScroll(0)
        } else {
            restoreViewportScroll(normalizeScrollY(currentSession.scrollY))
        }

        return () => {
            if (scrollFrameRef.current !== null) {
                cancelAnimationFrame(scrollFrameRef.current)
                scrollFrameRef.current = null
            }
            isProgrammaticScrollRef.current = false
        }
    }, [id, ensureSession, restoreViewportScroll])

    // Fetch backend snapshot history when authenticated
    useEffect(() => {
        if (!isAuthenticated) return
        void fetchSnapshotsRemote(id).then(() => {
            const updatedSession =
                useWorkspaceStateStore.getState().sessions[id]
            if (
                updatedSession &&
                !hasSyncedNotesFromRemoteRef.current &&
                pendingNotesRef.current === null
            ) {
                hasSyncedNotesFromRemoteRef.current = true
                setLocalNotes((prev) =>
                    prev === '' && updatedSession.notes
                        ? updatedSession.notes
                        : prev
                )
            }
        })
    }, [id, isAuthenticated, fetchSnapshotsRemote])

    // Track page scroll position with throttling
    useEffect(() => {
        const handleScroll = () => {
            if (isProgrammaticScrollRef.current) return

            pendingScrollRef.current = normalizeScrollY(window.scrollY)

            if (scrollTimerRef.current === null) {
                scrollTimerRef.current = setTimeout(() => {
                    scrollTimerRef.current = null
                    const nextScroll = pendingScrollRef.current
                    if (nextScroll !== null) {
                        pendingScrollRef.current = null
                        updateSession(id, { scrollY: nextScroll })
                    }
                }, SCROLL_THROTTLE_MS)
            }
        }

        window.addEventListener('scroll', handleScroll, { passive: true })

        return () => {
            window.removeEventListener('scroll', handleScroll)
        }
    }, [id, updateSession])

    // Flush pending edits on tab hide, page unload, or component unmount
    useEffect(() => {
        const handleVisibilityChange = () => {
            if (document.visibilityState === 'hidden') {
                flushPendingChanges()
            }
        }

        const handlePageHide = () => {
            flushPendingChanges()
        }

        document.addEventListener('visibilitychange', handleVisibilityChange)
        window.addEventListener('pagehide', handlePageHide)
        window.addEventListener('beforeunload', handlePageHide)

        return () => {
            document.removeEventListener(
                'visibilitychange',
                handleVisibilityChange
            )
            window.removeEventListener('pagehide', handlePageHide)
            window.removeEventListener('beforeunload', handlePageHide)
            flushPendingChanges()
        }
    }, [flushPendingChanges])

    // Calculate dashboard values
    const chartData = monthlyData.slice(-Number(period))

    const totalRevenue = chartData.reduce(
        (sum, item) => sum + item.revenue,
        0
    )

    const totalOrders = chartData.reduce((sum, item) => sum + item.orders, 0)

    const cards = [
        {
            title: 'Total Revenue',
            value: `$${totalRevenue.toLocaleString()}`,
            icon: DollarSign,
            change: '+12.8%',
        },
        {
            title: 'Total Orders',
            value: totalOrders.toLocaleString(),
            icon: ShoppingCart,
            change: '+8.4%',
        },
        {
            title: 'Customers',
            value: '2,450',
            icon: Users,
            change: '+6.2%',
        },
        {
            title: 'Growth',
            value: '18.6%',
            icon: TrendingUp,
            change: '+3.1%',
        },
    ]

    // Update selected period immediately
    const handlePeriodChange = (value: string) => {
        if (!canEdit) return
        flushPendingChanges()
        updateSession(id, {
            period: normalizePeriod(value),
        })
        setActionNotice(null)
    }

    // Update analyst notes locally and debounce IndexedDB persistence
    const handleNotesChange = (value: string) => {
        if (!canEdit) return
        setLocalNotes(value)
        pendingNotesRef.current = value
        setHasPendingChanges(true)
        setActionNotice(null)

        if (notesTimerRef.current !== null) {
            clearTimeout(notesTimerRef.current)
        }

        notesTimerRef.current = setTimeout(() => {
            notesTimerRef.current = null
            const notesToSave = pendingNotesRef.current
            if (notesToSave !== null) {
                pendingNotesRef.current = null
                updateSession(id, { notes: notesToSave })
            }
            setHasPendingChanges(false)
        }, NOTES_DEBOUNCE_MS)
    }

    // Flush latest changes and save snapshot (locally + backend when authenticated)
    const handleSave = async () => {
        if (!canEdit) {
            setActionNotice({
                type: 'error',
                message: 'Viewers cannot create snapshots in this workspace.',
            })
            return
        }

        flushPendingChanges()

        if (!isAuthenticated) {
            const snapshot = createSnapshot(id, 'manual')
            if (!snapshot) {
                setActionNotice({
                    type: 'error',
                    message: 'Could not create snapshot for this workspace.',
                })
                return
            }
            setActionNotice({
                type: 'snapshot',
                message: 'Snapshot saved locally',
            })
            return
        }

        setIsSavingSnapshot(true)
        const result = await createSnapshotRemote(id, 'manual')
        setIsSavingSnapshot(false)

        if (!result.ok || !result.snapshot) {
            setActionNotice({
                type: 'error',
                message:
                    result.error ??
                    'Could not create snapshot for this workspace.',
            })
            return
        }

        if (result.synced) {
            setActionNotice({
                type: 'snapshot',
                message: `Snapshot synced (Server v${result.snapshot.serverVersion ?? '?'})`,
            })
        } else {
            setActionNotice({
                type: 'warning',
                message: `Saved locally to IndexedDB (pending server sync: ${result.error ?? 'Network unavailable'})`,
            })
        }
    }

    const handleRetrySync = async (snapshotId: string) => {
        setRetryingSnapshotId(snapshotId)
        const result = await retryPendingSnapshotSync(id, snapshotId)
        setRetryingSnapshotId(null)

        if (result.synced && result.snapshot) {
            setActionNotice({
                type: 'snapshot',
                message: `Synced snapshot v${result.snapshot.serverVersion ?? '?'} to server`,
            })
        } else {
            setActionNotice({
                type: 'warning',
                message:
                    result.error ?? 'Still unable to reach FlowBack server.',
            })
        }
    }

    // Flush current edits (so safety backup captures them), restore snapshot, and restore scroll
    const handleRestore = async (snapshotId: string) => {
        flushPendingChanges()
        const result = isAuthenticated
            ? await restoreSnapshotRemote(id, snapshotId, {
                  syncPreRestoreBackup: canEdit,
              })
            : restoreSnapshot(snapshotId)

        if (!result.ok || !result.snapshot) {
            setActionNotice({
                type: 'error',
                message: result.error ?? 'Failed to restore snapshot.',
            })
            return
        }

        pendingNotesRef.current = null
        pendingScrollRef.current = null
        clearTimers()
        setHasPendingChanges(false)
        setLocalNotes(result.snapshot.notes)
        restoreViewportScroll(result.snapshot.scrollY)
        setActionNotice({
            type: 'restored',
            message: result.backupSnapshot
                ? 'Snapshot restored (pre-restore backup saved)'
                : 'Snapshot restored',
        })
    }

    const handleVersionLookup = async (e: React.FormEvent) => {
        e.preventDefault()
        const parsedVersion = Number.parseInt(versionInput.trim(), 10)
        if (!Number.isFinite(parsedVersion) || parsedVersion < 1) {
            setActionNotice({
                type: 'error',
                message: 'Enter a valid snapshot version number (1 or higher).',
            })
            return
        }

        setIsLookingUpVersion(true)
        try {
            const found = await fetchSnapshotByVersionRemote(id, parsedVersion)
            setInspectedSnapshot(found)
            setActionNotice(null)
        } catch (err) {
            setActionNotice({
                type: 'error',
                message:
                    err instanceof Error
                        ? err.message
                        : `Snapshot version v${parsedVersion} not found.`,
            })
        } finally {
            setIsLookingUpVersion(false)
        }
    }

    const handleInspectSnapshot = async (snapshot: WorkspaceSnapshot) => {
        if (!isAuthenticated || snapshot.syncStatus !== 'synced') {
            setInspectedSnapshot(snapshot)
            return
        }

        try {
            const detailed = await fetchSnapshotByIdRemote(id, snapshot.id)
            setInspectedSnapshot(detailed)
        } catch {
            setInspectedSnapshot(snapshot)
        }
    }

    const handleUpdateWorkspace = async (e: React.FormEvent) => {
        e.preventDefault()
        setEditError(null)
        if (!editName.trim()) {
            setEditError('Workspace name is required.')
            return
        }

        setIsUpdatingWorkspace(true)
        try {
            await updateWorkspaceRemote(id, {
                name: editName.trim(),
                clientSlug: editClientSlug.trim() || undefined,
                description: editDescription.trim(),
            })
            setShowEditModal(false)
            setActionNotice({
                type: 'snapshot',
                message: 'Workspace details updated.',
            })
        } catch (err) {
            setEditError(
                err instanceof Error
                    ? err.message
                    : 'Failed to update workspace.'
            )
        } finally {
            setIsUpdatingWorkspace(false)
        }
    }

    const handleDeleteWorkspace = async () => {
        setDeleteError(null)
        setIsDeletingWorkspace(true)
        try {
            await deleteWorkspaceRemote(id)
            navigate('/', { replace: true })
        } catch (err) {
            setDeleteError(
                err instanceof Error
                    ? err.message
                    : 'Failed to delete workspace.'
            )
            setIsDeletingWorkspace(false)
        }
    }

    // Determine honest persistence badge & footer status
    let headerBadgeText = '● Local storage ready'
    let headerBadgeClass = 'bg-slate-100 text-slate-700'

    if (persistenceStatus === 'error' || persistenceError) {
        headerBadgeText = '● Save error'
        headerBadgeClass = 'bg-red-50 text-red-700'
    } else if (
        hasPendingChanges ||
        persistenceStatus === 'saving' ||
        isSavingSnapshot
    ) {
        headerBadgeText = isSavingSnapshot
            ? '● Syncing snapshot...'
            : '● Saving locally...'
        headerBadgeClass = 'bg-amber-50 text-amber-700'
    } else if (persistenceStatus === 'saved' || session?.lastSaved) {
        headerBadgeText = '● Saved locally'
        headerBadgeClass = 'bg-green-50 text-green-700'
    }

    let footerStatusText = 'Ready to save locally'
    if (persistenceStatus === 'error' || persistenceError) {
        footerStatusText = `Local save failed: ${persistenceError ?? 'Storage unavailable'}`
    } else if (actionNotice?.type === 'error') {
        footerStatusText = actionNotice.message
    } else if (hasPendingChanges) {
        footerStatusText = 'Unsaved local changes — saving...'
    } else if (persistenceStatus === 'saving') {
        footerStatusText = 'Saving to IndexedDB...'
    } else if (actionNotice) {
        footerStatusText = actionNotice.message
    } else if (persistenceStatus === 'saved' || session?.lastSaved) {
        footerStatusText = 'Changes saved to IndexedDB'
    }

    return (
        <div className="min-h-screen bg-slate-50 p-5 lg:p-8">
            <div className="mx-auto max-w-7xl">
                {/* Navigation */}
                <button
                    type="button"
                    onClick={() => {
                        flushPendingChanges()
                        navigate('/')
                    }}
                    className="mb-6 flex items-center gap-2 text-sm text-indigo-600 hover:text-indigo-700"
                >
                    <ArrowLeft size={18} />
                    Back to Dashboard
                </button>

                {/* Read-only notice for VIEWER role */}
                {!canEdit && (
                    <div
                        role="status"
                        className="mb-6 flex items-center gap-2 rounded-lg border border-slate-200 bg-slate-100 px-4 py-3 text-sm text-slate-700"
                    >
                        <Eye size={16} />
                        <span>
                            Read-only access (VIEWER). Editing workspace state,
                            notes, and saving new snapshots are disabled.
                        </span>
                    </div>
                )}

                {/* Storage or action error / warning banner */}
                {(persistenceError ||
                    actionNotice?.type === 'error' ||
                    actionNotice?.type === 'warning') && (
                    <div
                        role="alert"
                        className={`mb-6 flex items-center gap-2 rounded-lg border px-4 py-3 text-sm ${
                            actionNotice?.type === 'warning'
                                ? 'border-amber-200 bg-amber-50 text-amber-800'
                                : 'border-red-200 bg-red-50 text-red-700'
                        }`}
                    >
                        <AlertTriangle size={16} />
                        <span>
                            {actionNotice?.type === 'error' ||
                            actionNotice?.type === 'warning'
                                ? actionNotice.message
                                : `Local persistence error: ${persistenceError}`}
                        </span>
                    </div>
                )}

                {snapshotSyncError && actionNotice?.type !== 'warning' && (
                    <div className="mb-6 flex items-center gap-2 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
                        <AlertTriangle size={16} />
                        <span>Snapshot sync warning: {snapshotSyncError}</span>
                    </div>
                )}

                {/* Workspace Header */}
                <header className="mb-8 flex flex-wrap items-center justify-between gap-4">
                    <div>
                        <div className="flex flex-wrap items-center gap-2">
                            <h1 className="text-2xl font-bold text-slate-900">
                                {workspace.name}
                            </h1>
                            {workspace.isDemo && (
                                <span className="rounded-full bg-slate-200 px-2.5 py-0.5 text-xs font-medium text-slate-700">
                                    Demo workspace
                                </span>
                            )}
                            {workspace.role && (
                                <span className="rounded-full bg-indigo-50 px-2.5 py-0.5 text-xs font-medium text-indigo-700">
                                    {workspace.role}
                                </span>
                            )}
                            {typeof workspace.currentServerVersion ===
                                'number' && (
                                <span className="rounded-full bg-slate-200 px-2.5 py-0.5 text-xs font-medium text-slate-700">
                                    Server v{workspace.currentServerVersion}
                                </span>
                            )}
                        </div>

                        <p className="mt-1 text-sm text-slate-500">
                            {workspace.description}
                        </p>
                    </div>

                    <div className="flex flex-wrap items-center gap-3">
                        <span
                            className={`rounded-full px-3 py-2 text-xs font-medium ${headerBadgeClass}`}
                        >
                            {headerBadgeText}
                        </span>

                        {isAuthenticated && canEdit && (
                            <button
                                type="button"
                                onClick={() => {
                                    setEditName(workspace.name)
                                    setEditClientSlug(
                                        workspace.clientSlug ?? ''
                                    )
                                    setEditDescription(workspace.description)
                                    setEditError(null)
                                    setShowEditModal(true)
                                }}
                                className="flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
                            >
                                <Pencil size={14} />
                                Edit
                            </button>
                        )}

                        {isAuthenticated && canManage && (
                            <button
                                type="button"
                                onClick={() => {
                                    setDeleteError(null)
                                    setShowDeleteConfirm(true)
                                }}
                                className="flex items-center gap-1.5 rounded-lg border border-red-200 bg-white px-3 py-2 text-xs font-medium text-red-600 hover:bg-red-50"
                            >
                                <Trash2 size={14} />
                                Delete
                            </button>
                        )}

                        <select
                            aria-label="Analytics period"
                            value={period}
                            disabled={!canEdit}
                            onChange={(e) => handlePeriodChange(e.target.value)}
                            className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm disabled:cursor-not-allowed disabled:bg-slate-100"
                        >
                            <option value="3">Last 3 months</option>
                            <option value="6">Last 6 months</option>
                            <option value="12">Last 12 months</option>
                        </select>

                        <button
                            type="button"
                            disabled={!canEdit || isSavingSnapshot}
                            onClick={() => void handleSave()}
                            className="flex items-center gap-2 rounded-lg bg-indigo-600 px-4 py-2 text-sm text-white hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-50"
                        >
                            <Camera size={16} />
                            {isSavingSnapshot
                                ? 'Saving...'
                                : 'Save Snapshot'}
                        </button>
                    </div>
                </header>

                {/* KPI Cards */}
                <section className="mb-8 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
                    {cards.map((card) => {
                        const Icon = card.icon

                        return (
                            <div
                                key={card.title}
                                className="rounded-xl border bg-white p-5 shadow-sm"
                            >
                                <div className="flex items-center justify-between">
                                    <p className="text-sm text-slate-500">
                                        {card.title}
                                    </p>

                                    <Icon
                                        size={20}
                                        className="text-indigo-600"
                                    />
                                </div>

                                <h2 className="mt-4 text-2xl font-bold text-slate-900">
                                    {card.value}
                                </h2>

                                <p className="mt-2 text-sm text-green-600">
                                    {card.change} vs previous period
                                </p>
                            </div>
                        )
                    })}
                </section>

                {/* Revenue Chart */}
                <section className="mb-8 rounded-xl border bg-white p-6 shadow-sm">
                    <div className="mb-6 flex flex-wrap items-center justify-between gap-2">
                        <div>
                            <h2 className="mb-1 text-lg font-semibold text-slate-900">
                                Revenue Analytics
                            </h2>
                            <p className="text-sm text-slate-500">
                                Monthly revenue performance
                            </p>
                        </div>
                        <span className="rounded-md bg-slate-100 px-2.5 py-1 text-xs font-medium text-slate-600">
                            Sample analytics dataset
                        </span>
                    </div>

                    <div className="h-80 w-full">
                        <ResponsiveContainer width="100%" height="100%">
                            <LineChart data={chartData}>
                                <CartesianGrid
                                    strokeDasharray="3 3"
                                    vertical={false}
                                />

                                <XAxis dataKey="month" />

                                <YAxis />

                                <Tooltip
                                    formatter={(value) =>
                                        `$${Number(value).toLocaleString()}`
                                    }
                                />

                                <Line
                                    type="monotone"
                                    dataKey="revenue"
                                    stroke="#4f46e5"
                                    strokeWidth={3}
                                    dot={{ r: 4 }}
                                />
                            </LineChart>
                        </ResponsiveContainer>
                    </div>
                </section>

                {/* Regional Sales */}
                <section className="mb-8 rounded-xl border bg-white p-6 shadow-sm">
                    <div className="mb-5 flex flex-wrap items-center justify-between gap-2">
                        <h2 className="text-lg font-semibold text-slate-900">
                            Regional Sales Performance
                        </h2>
                        <span className="rounded-md bg-slate-100 px-2.5 py-1 text-xs font-medium text-slate-600">
                            Sample data
                        </span>
                    </div>

                    <div className="overflow-x-auto">
                        <table className="w-full text-left text-sm">
                            <thead className="border-b text-slate-500">
                                <tr>
                                    <th className="py-3">Region</th>
                                    <th className="py-3">Revenue</th>
                                    <th className="py-3">Growth</th>
                                </tr>
                            </thead>

                            <tbody>
                                {sales.map((item) => (
                                    <tr
                                        key={item.region}
                                        className="border-b last:border-0"
                                    >
                                        <td className="py-4 font-medium">
                                            {item.region}
                                        </td>

                                        <td className="py-4">{item.revenue}</td>

                                        <td className="py-4 text-green-600">
                                            {item.growth}
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                </section>

                {/* Analyst Notes */}
                <section className="mb-8 rounded-xl border bg-white p-6 shadow-sm">
                    <div className="mb-4 flex items-center gap-2">
                        <StickyNote className="text-indigo-600" size={20} />

                        <h2 className="text-lg font-semibold">Analyst Notes</h2>
                    </div>

                    <textarea
                        aria-label="Analyst Notes"
                        value={localNotes}
                        readOnly={!canEdit}
                        onChange={(e) => handleNotesChange(e.target.value)}
                        placeholder={
                            canEdit
                                ? 'Write your analysis, observations and important findings...'
                                : 'Read-only workspace notes'
                        }
                        rows={5}
                        className="w-full resize-y rounded-lg border border-slate-200 p-4 text-sm outline-none focus:border-indigo-500 read-only:bg-slate-50"
                    />

                    <div className="mt-3 flex items-center justify-between">
                        <span
                            data-testid="save-status-text"
                            className={`text-xs ${
                                persistenceError ||
                                actionNotice?.type === 'error'
                                    ? 'text-red-600'
                                    : hasPendingChanges ||
                                        persistenceStatus === 'saving' ||
                                        actionNotice?.type === 'warning'
                                      ? 'text-amber-600'
                                      : 'text-slate-500'
                            }`}
                        >
                            {footerStatusText}
                        </span>

                        <button
                            type="button"
                            disabled={!canEdit || isSavingSnapshot}
                            onClick={() => void handleSave()}
                            className="flex items-center gap-2 rounded-lg bg-indigo-600 px-4 py-2 text-sm text-white hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-50"
                        >
                            <Save size={16} />
                            {isSavingSnapshot
                                ? 'Saving...'
                                : 'Save Snapshot'}
                        </button>
                    </div>
                </section>

                {/* Recovery Timeline */}
                <section className="rounded-xl border bg-white p-6 shadow-sm">
                    <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
                        <h2 className="text-lg font-semibold text-slate-900">
                            Recovery Timeline
                        </h2>

                        {isAuthenticated && (
                            <div className="flex flex-wrap items-center gap-2">
                                <form
                                    onSubmit={handleVersionLookup}
                                    className="flex items-center gap-1.5"
                                >
                                    <input
                                        type="number"
                                        min={1}
                                        aria-label="Lookup snapshot version"
                                        placeholder="Version #"
                                        value={versionInput}
                                        onChange={(e) =>
                                            setVersionInput(e.target.value)
                                        }
                                        className="w-24 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs outline-none focus:border-indigo-500"
                                    />
                                    <button
                                        type="submit"
                                        disabled={isLookingUpVersion}
                                        className="flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                                    >
                                        <Search size={13} />
                                        Find
                                    </button>
                                </form>

                                <button
                                    type="button"
                                    disabled={isLoadingSnapshots}
                                    onClick={() =>
                                        void fetchSnapshotsRemote(id)
                                    }
                                    className="flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                                >
                                    <RefreshCw
                                        size={13}
                                        className={
                                            isLoadingSnapshots
                                                ? 'animate-spin'
                                                : ''
                                        }
                                    />
                                    Sync History
                                </button>
                            </div>
                        )}
                    </div>

                    {isLoadingSnapshots && snapshots.length === 0 ? (
                        <p className="text-sm text-slate-500">
                            Loading snapshot history from server...
                        </p>
                    ) : snapshots.length === 0 ? (
                        <p className="text-sm text-slate-500">
                            No snapshots yet. Save a snapshot to create your
                            first recovery point.
                        </p>
                    ) : (
                        <div className="space-y-3">
                            {snapshots.map((snapshot) => (
                                <div
                                    key={snapshot.id}
                                    className="flex flex-wrap items-center justify-between gap-3 rounded-lg border p-4"
                                >
                                    <div className="min-w-0 flex-1">
                                        <div className="flex flex-wrap items-center gap-2">
                                            <p className="font-medium text-slate-900">
                                                {snapshot.reason ===
                                                'pre-restore'
                                                    ? 'Safety Backup (Pre-Restore)'
                                                    : 'Workspace Snapshot'}
                                            </p>
                                            {typeof snapshot.serverVersion ===
                                                'number' && (
                                                <span className="rounded-full bg-indigo-50 px-2 py-0.5 text-xs font-medium text-indigo-700">
                                                    v{snapshot.serverVersion}
                                                </span>
                                            )}
                                            {snapshot.reason ===
                                                'pre-restore' && (
                                                <span className="rounded-full bg-amber-50 px-2 py-0.5 text-xs font-medium text-amber-700">
                                                    Auto-backup
                                                </span>
                                            )}
                                            {snapshot.syncStatus ===
                                                'pending' && (
                                                <span className="rounded-full bg-amber-50 px-2 py-0.5 text-xs font-medium text-amber-700">
                                                    Pending sync
                                                </span>
                                            )}
                                        </div>

                                        <p className="text-xs text-slate-500">
                                            {new Date(
                                                snapshot.createdAt
                                            ).toLocaleString()}
                                            {' · '}
                                            Last{' '}
                                            {normalizePeriod(snapshot.period)}{' '}
                                            months
                                            {' · '}
                                            Scroll{' '}
                                            {normalizeScrollY(snapshot.scrollY)}
                                            px
                                        </p>

                                        {snapshot.notes && (
                                            <p className="mt-1 truncate text-xs text-slate-400">
                                                {snapshot.notes}
                                            </p>
                                        )}
                                    </div>

                                    <div className="flex items-center gap-2">
                                        {isAuthenticated &&
                                            snapshot.syncStatus === 'pending' &&
                                            canEdit && (
                                                <button
                                                    type="button"
                                                    disabled={
                                                        retryingSnapshotId ===
                                                        snapshot.id
                                                    }
                                                    onClick={() =>
                                                        void handleRetrySync(
                                                            snapshot.id
                                                        )
                                                    }
                                                    className="rounded-lg border border-amber-300 px-3 py-2 text-xs font-medium text-amber-700 hover:bg-amber-50 disabled:opacity-50"
                                                >
                                                    {retryingSnapshotId ===
                                                    snapshot.id
                                                        ? 'Syncing...'
                                                        : 'Retry Sync'}
                                                </button>
                                            )}

                                        {isAuthenticated && (
                                            <button
                                                type="button"
                                                onClick={() =>
                                                    void handleInspectSnapshot(
                                                        snapshot
                                                    )
                                                }
                                                className="rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-600 hover:bg-slate-50"
                                            >
                                                Inspect
                                            </button>
                                        )}

                                        <button
                                            type="button"
                                            onClick={() =>
                                                void handleRestore(snapshot.id)
                                            }
                                            className="rounded-lg border border-indigo-200 px-4 py-2 text-sm text-indigo-600 hover:bg-indigo-50"
                                        >
                                            Restore
                                        </button>
                                    </div>
                                </div>
                            ))}
                        </div>
                    )}
                </section>
            </div>

            {/* Edit Workspace Modal */}
            {showEditModal && (
                <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/40 p-4">
                    <form
                        onSubmit={handleUpdateWorkspace}
                        className="w-full max-w-md rounded-2xl bg-white p-6 shadow-xl"
                    >
                        <div className="mb-5 flex items-center justify-between">
                            <h2 className="text-lg font-bold text-slate-900">
                                Edit Workspace
                            </h2>
                            <button
                                type="button"
                                aria-label="Close edit modal"
                                onClick={() => setShowEditModal(false)}
                            >
                                <X size={20} />
                            </button>
                        </div>

                        {editError && (
                            <div
                                role="alert"
                                className="mb-4 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700"
                            >
                                {editError}
                            </div>
                        )}

                        <label className="mb-1.5 block text-sm font-medium text-slate-700">
                            Workspace name
                        </label>
                        <input
                            value={editName}
                            onChange={(e) => setEditName(e.target.value)}
                            required
                            maxLength={80}
                            className="mb-4 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-indigo-500"
                        />

                        <label className="mb-1.5 block text-sm font-medium text-slate-700">
                            Client slug
                        </label>
                        <input
                            value={editClientSlug}
                            onChange={(e) => setEditClientSlug(e.target.value)}
                            maxLength={120}
                            className="mb-4 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-indigo-500"
                        />

                        <label className="mb-1.5 block text-sm font-medium text-slate-700">
                            Description
                        </label>
                        <textarea
                            value={editDescription}
                            onChange={(e) => setEditDescription(e.target.value)}
                            rows={2}
                            maxLength={250}
                            className="mb-6 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-indigo-500"
                        />

                        <div className="flex justify-end gap-3">
                            <button
                                type="button"
                                onClick={() => setShowEditModal(false)}
                                className="rounded-lg border px-4 py-2 text-sm"
                            >
                                Cancel
                            </button>
                            <button
                                type="submit"
                                disabled={isUpdatingWorkspace}
                                className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white disabled:opacity-60"
                            >
                                {isUpdatingWorkspace
                                    ? 'Saving...'
                                    : 'Save Changes'}
                            </button>
                        </div>
                    </form>
                </div>
            )}

            {/* Delete Workspace Confirmation Modal */}
            {showDeleteConfirm && (
                <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/40 p-4">
                    <div className="w-full max-w-md rounded-2xl bg-white p-6 shadow-xl">
                        <h2 className="text-lg font-bold text-slate-900">
                            Delete Workspace
                        </h2>
                        <p className="mt-2 text-sm text-slate-600">
                            Delete{' '}
                            <span className="font-semibold">
                                {workspace.name}
                            </span>
                            ? This removes the workspace and its synced snapshot
                            history on the server.
                        </p>

                        {deleteError && (
                            <div
                                role="alert"
                                className="mt-4 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700"
                            >
                                {deleteError}
                            </div>
                        )}

                        <div className="mt-6 flex justify-end gap-3">
                            <button
                                type="button"
                                onClick={() => setShowDeleteConfirm(false)}
                                className="rounded-lg border px-4 py-2 text-sm"
                            >
                                Cancel
                            </button>
                            <button
                                type="button"
                                disabled={isDeletingWorkspace}
                                onClick={() => void handleDeleteWorkspace()}
                                className="rounded-lg bg-red-600 px-4 py-2 text-sm font-medium text-white hover:bg-red-700 disabled:opacity-60"
                            >
                                {isDeletingWorkspace
                                    ? 'Deleting...'
                                    : 'Delete Workspace'}
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {/* Inspect Snapshot Modal */}
            {inspectedSnapshot && (
                <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/40 p-4">
                    <div className="w-full max-w-lg rounded-2xl bg-white p-6 shadow-xl">
                        <div className="mb-4 flex items-center justify-between">
                            <h2 className="text-lg font-bold text-slate-900">
                                Snapshot Details
                                {inspectedSnapshot.serverVersion
                                    ? ` · v${inspectedSnapshot.serverVersion}`
                                    : ''}
                            </h2>
                            <button
                                type="button"
                                aria-label="Close snapshot details"
                                onClick={() => setInspectedSnapshot(null)}
                            >
                                <X size={20} />
                            </button>
                        </div>

                        <dl className="space-y-2 text-sm text-slate-600">
                            <div className="flex justify-between gap-4">
                                <dt className="font-medium text-slate-500">
                                    Snapshot ID
                                </dt>
                                <dd className="truncate font-mono text-xs text-slate-800">
                                    {inspectedSnapshot.id}
                                </dd>
                            </div>
                            <div className="flex justify-between gap-4">
                                <dt className="font-medium text-slate-500">
                                    Period
                                </dt>
                                <dd>
                                    Last{' '}
                                    {normalizePeriod(inspectedSnapshot.period)}{' '}
                                    months
                                </dd>
                            </div>
                            <div className="flex justify-between gap-4">
                                <dt className="font-medium text-slate-500">
                                    Scroll Position
                                </dt>
                                <dd>
                                    {normalizeScrollY(
                                        inspectedSnapshot.scrollY
                                    )}
                                    px
                                </dd>
                            </div>
                            <div className="flex justify-between gap-4">
                                <dt className="font-medium text-slate-500">
                                    Reason
                                </dt>
                                <dd>
                                    {inspectedSnapshot.reason ?? 'manual'}
                                </dd>
                            </div>
                            <div className="flex justify-between gap-4">
                                <dt className="font-medium text-slate-500">
                                    Captured At
                                </dt>
                                <dd>
                                    {new Date(
                                        inspectedSnapshot.createdAt
                                    ).toLocaleString()}
                                </dd>
                            </div>
                            <div>
                                <dt className="mb-1 font-medium text-slate-500">
                                    Notes
                                </dt>
                                <dd className="max-h-36 overflow-auto rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs text-slate-700">
                                    {inspectedSnapshot.notes || '(No notes)'}
                                </dd>
                            </div>
                        </dl>

                        <div className="mt-6 flex justify-end gap-3">
                            <button
                                type="button"
                                onClick={() => setInspectedSnapshot(null)}
                                className="rounded-lg border px-4 py-2 text-sm"
                            >
                                Close
                            </button>
                            <button
                                type="button"
                                onClick={() => {
                                    const targetId = inspectedSnapshot.id
                                    setInspectedSnapshot(null)
                                    void handleRestore(targetId)
                                }}
                                className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-700"
                            >
                                Restore Snapshot
                            </button>
                        </div>
                    </div>
                </div>
            )}
        </div>
    )
}

function WorkspacePage() {
    const { id } = useParams()
    const navigate = useNavigate()
    const isAuthenticated = useAuthStore((state) => state.isAuthenticated)

    const workspacesHasHydrated = useStorageStatusStore(
        (state) => selectKeyStatus(state, WORKSPACES_STORAGE_KEY).hasHydrated
    )
    const stateHasHydrated = useStorageStatusStore(
        (state) => selectKeyStatus(state, STATE_ENGINE_STORAGE_KEY).hasHydrated
    )
    const workspace = useWorkspaceStore((state) =>
        state.workspaces.find((item) => item.id === id)
    )
    const remoteError = useWorkspaceStore((state) => state.remoteError)
    const loadWorkspaceRemote = useWorkspaceStore(
        (state) => state.loadWorkspaceRemote
    )

    const [remoteResolvedId, setRemoteResolvedId] = useState<string | null>(
        null
    )

    useEffect(() => {
        if (!isAuthenticated || !id) return
        let cancelled = false
        void loadWorkspaceRemote(id).finally(() => {
            if (!cancelled) {
                setRemoteResolvedId(id)
            }
        })
        return () => {
            cancelled = true
        }
    }, [id, isAuthenticated, loadWorkspaceRemote])

    const waitingForRemoteLookup =
        Boolean(isAuthenticated && id) &&
        remoteResolvedId !== id &&
        !workspace

    if (!workspacesHasHydrated || !stateHasHydrated || waitingForRemoteLookup) {
        return (
            <div className="flex min-h-screen items-center justify-center bg-slate-50 p-6">
                <div className="rounded-xl border border-slate-200 bg-white px-6 py-5 text-sm text-slate-600 shadow-sm">
                    {waitingForRemoteLookup
                        ? 'Loading workspace from server...'
                        : 'Loading workspace from local storage...'}
                </div>
            </div>
        )
    }

    if (!workspace || !id) {
        return (
            <div className="p-10">
                <h1 className="text-xl font-bold text-slate-900">
                    Workspace not found
                </h1>
                <p className="mt-2 text-sm text-slate-500">
                    {isAuthenticated && remoteError
                        ? remoteError
                        : 'The requested workspace does not exist in storage.'}
                </p>

                <button
                    type="button"
                    onClick={() => navigate('/')}
                    className="mt-4 text-sm font-medium text-indigo-600 hover:text-indigo-700"
                >
                    Back to Dashboard
                </button>
            </div>
        )
    }

    return <WorkspaceEditor key={id} id={id} workspace={workspace} />
}

export default WorkspacePage

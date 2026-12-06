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
    CloudUpload,
    GitMerge,
    WifiOff,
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
    CLIENT_SLUG_MAX_LENGTH,
    useWorkspaceStore,
    WORKSPACES_STORAGE_KEY,
    type Workspace,
} from '../store/workspaceStore'
import {
    normalizePeriod,
    normalizeScrollY,
    STATE_ENGINE_STORAGE_KEY,
    useWorkspaceStateStore,
    type RestoreSnapshotResult,
    type WorkspaceSession,
    type WorkspaceSnapshot,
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
    ConflictAlreadyResolvedError,
    cancelScheduledWorkspaceSync,
    flushSyncQueue,
    loadOpenConflicts,
    refreshOpenConflictsAndReconcile,
    resolveWorkspaceConflict,
    scheduleWorkspaceSync,
} from '../services/syncEngine'
import type { ConflictResponse } from '../api/types'
import { RecoveryEventsPanel } from '../components/workspace/RecoveryEventsPanel'
import { ModalDialog } from '../components/common/ModalDialog'

const NOTES_DEBOUNCE_MS = 450
const SCROLL_THROTTLE_MS = 250
const EMPTY_CONFLICTS: ConflictResponse[] = []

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
    const fetchRecoveryEventsRemote = useWorkspaceStateStore(
        (state) => state.fetchRecoveryEventsRemote
    )
    const snapshotPagination = useWorkspaceStateStore(
        (state) => state.snapshotPaginationByWorkspace[id]
    )
    const setEditorPending = useWorkspaceStateStore(
        (state) => state.setEditorPending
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
    const lookupSnapshotByVersion = useWorkspaceStateStore(
        (state) => state.lookupSnapshotByVersion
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

    const isOnline = useSyncQueueStore((state) => state.isOnline)
    const isProcessingQueue = useSyncQueueStore((state) => state.isProcessing)
    const lastSyncError = useSyncQueueStore((state) => state.lastSyncError)
    const allQueueItems = useSyncQueueStore((state) => state.items)
    const openConflicts = useSyncQueueStore(
        (state) => state.conflictsByWorkspace[id] ?? EMPTY_CONFLICTS
    )
    const hasOpenConflict = isAuthenticated && openConflicts.length > 0
    const isWorkspaceEditable = canEdit && !hasOpenConflict
    const workspaceQueueItems = allQueueItems.filter(
        (item) => item.workspaceId === id
    )
    const hasPendingSync =
        workspaceQueueItems.length > 0 || Boolean(session?.dirty)

    const [localNotes, setLocalNotes] = useState(() => session?.notes ?? '')
    const [hasPendingChanges, setHasPendingChanges] = useState(false)
    const [actionNotice, setActionNotice] = useState<ActionNotice>(null)
    const [isSavingSnapshot, setIsSavingSnapshot] = useState(false)
    const [retryingSnapshotId, setRetryingSnapshotId] = useState<string | null>(
        null
    )
    const [resolvingConflictId, setResolvingConflictId] = useState<
        string | null
    >(null)
    const [mergeDrafts, setMergeDrafts] = useState<Record<string, string>>({})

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
    const [inspectedSource, setInspectedSource] = useState<
        'server' | 'cache' | 'local' | null
    >(null)

    const pendingNotesRef = useRef<string | null>(null)
    const pendingScrollRef = useRef<number | null>(null)
    const notesTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
    const scrollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
    const isProgrammaticScrollRef = useRef(false)
    const scrollFrameRef = useRef<number | null>(null)
    const lastAppliedRemoteVersionRef = useRef<number | null>(null)
    const isDeletedRef = useRef(false)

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

        if (isDeletedRef.current) {
            pendingNotesRef.current = null
            pendingScrollRef.current = null
            setEditorPending(id, false)
            setHasPendingChanges(false)
            return
        }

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

        setEditorPending(id, false)

        if (hasChanges) {
            updateSession(id, changes)
            if (isAuthenticated && canEdit) {
                scheduleWorkspaceSync(id)
            }
        }
        setHasPendingChanges(false)
    }, [id, clearTimers, setEditorPending, updateSession, isAuthenticated, canEdit])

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

    const refreshRemoteHistory = useCallback(async () => {
        if (!isAuthenticated || workspace.isDemo) return
        const priorSession = useWorkspaceStateStore.getState().sessions[id]
        const priorVersion = priorSession?.baseServerVersion ?? 0
        const priorLastSaved = priorSession?.lastSaved ?? null

        await fetchSnapshotsRemote(id, 0)
        const updatedSession = useWorkspaceStateStore.getState().sessions[id]
        const updatedVersion = updatedSession?.baseServerVersion ?? 0

        if (
            updatedSession &&
            !updatedSession.dirty &&
            pendingNotesRef.current === null &&
            (priorLastSaved === null ||
                updatedVersion > priorVersion ||
                lastAppliedRemoteVersionRef.current !== updatedVersion)
        ) {
            lastAppliedRemoteVersionRef.current = updatedVersion
            setLocalNotes(updatedSession.notes)
            if (pendingScrollRef.current === null) {
                restoreViewportScroll(updatedSession.scrollY)
            }
        }
    }, [id, isAuthenticated, workspace.isDemo, fetchSnapshotsRemote, restoreViewportScroll])

    // Fetch backend snapshot history, open conflicts, and recovery events when authenticated
    useEffect(() => {
        if (!isAuthenticated || workspace.isDemo) return
        void loadOpenConflicts(id)
        void refreshRemoteHistory()
        void fetchRecoveryEventsRemote(id, 0)
    }, [
        id,
        isAuthenticated,
        workspace.isDemo,
        refreshRemoteHistory,
        fetchRecoveryEventsRemote,
    ])

    // Refresh open conflicts when the browser tab regains focus or becomes visible
    useEffect(() => {
        if (!isAuthenticated || workspace.isDemo) return
        let cancelled = false

        const syncConflictsOnFocus = async () => {
            if (typeof navigator !== 'undefined' && navigator.onLine === false) {
                return
            }
            const { reconciledRemoteResolution } =
                await refreshOpenConflictsAndReconcile(id)
            if (cancelled) return

            if (reconciledRemoteResolution) {
                const updatedSession =
                    useWorkspaceStateStore.getState().sessions[id]
                if (updatedSession) {
                    pendingNotesRef.current = null
                    pendingScrollRef.current = null
                    clearTimers()
                    setEditorPending(id, false)
                    setHasPendingChanges(false)
                    setLocalNotes(updatedSession.notes)
                    restoreViewportScroll(updatedSession.scrollY)
                }
                setActionNotice({
                    type: 'warning',
                    message:
                        'Active conflict was resolved on another session. Synced to latest server state.',
                })
                return
            }

            void refreshRemoteHistory()
        }

        const handleWindowFocus = () => {
            void syncConflictsOnFocus()
        }
        const handleVisibilityChange = () => {
            if (document.visibilityState === 'visible') {
                void syncConflictsOnFocus()
            }
        }

        window.addEventListener('focus', handleWindowFocus)
        document.addEventListener('visibilitychange', handleVisibilityChange)
        return () => {
            cancelled = true
            window.removeEventListener('focus', handleWindowFocus)
            document.removeEventListener(
                'visibilitychange',
                handleVisibilityChange
            )
        }
    }, [
        id,
        isAuthenticated,
        workspace.isDemo,
        clearTimers,
        setEditorPending,
        restoreViewportScroll,
        refreshRemoteHistory,
    ])

    // Track page scroll position with throttling
    useEffect(() => {
        if (!isWorkspaceEditable) return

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
    }, [id, isWorkspaceEditable, updateSession])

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
            cancelScheduledWorkspaceSync(id)
        }
    }, [flushPendingChanges, id])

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
        if (!isWorkspaceEditable) return
        flushPendingChanges()
        updateSession(id, {
            period: normalizePeriod(value),
        })
        if (isAuthenticated) {
            scheduleWorkspaceSync(id)
        }
        setActionNotice(null)
    }

    // Update analyst notes locally and debounce IndexedDB persistence
    const handleNotesChange = (value: string) => {
        if (!isWorkspaceEditable) return
        setLocalNotes(value)
        pendingNotesRef.current = value
        setEditorPending(id, true)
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
                setEditorPending(id, false)
                updateSession(id, { notes: notesToSave })
                if (isAuthenticated) {
                    scheduleWorkspaceSync(id)
                }
            } else {
                setEditorPending(id, false)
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
        if (hasOpenConflict) {
            setActionNotice({
                type: 'warning',
                message:
                    'Resolve the active sync conflict before saving a snapshot.',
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
        if (!canEdit) {
            setActionNotice({
                type: 'error',
                message: 'Viewers cannot sync snapshots in this workspace.',
            })
            return
        }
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

    // Flush current edits (so safety backup captures them), apply local restore immediately, then sync backup
    const applyLocalRestoreState = (result: RestoreSnapshotResult) => {
        if (!result.ok || !result.snapshot) return
        pendingNotesRef.current = null
        pendingScrollRef.current = null
        clearTimers()
        setEditorPending(id, false)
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

    const handleRestore = async (snapshotId: string) => {
        if (!canEdit) {
            setActionNotice({
                type: 'error',
                message: 'Viewers cannot restore snapshots in this workspace.',
            })
            return
        }
        if (hasOpenConflict) {
            setActionNotice({
                type: 'warning',
                message:
                    'Resolve the active sync conflict before restoring a snapshot.',
            })
            return
        }

        flushPendingChanges()

        let localApplied = false
        const result = isAuthenticated
            ? await restoreSnapshotRemote(id, snapshotId, {
                  syncPreRestoreBackup: canEdit,
                  onLocalRestored: (localResult) => {
                      localApplied = true
                      applyLocalRestoreState(localResult)
                  },
              })
            : restoreSnapshot(snapshotId)

        if (!isAuthenticated && result.ok && result.snapshot) {
            localApplied = true
            applyLocalRestoreState(result)
        }

        if (!result.ok || !result.snapshot) {
            if (!localApplied) {
                setActionNotice({
                    type: 'error',
                    message: result.error ?? 'Failed to restore snapshot.',
                })
            }
            return
        }

        if (isAuthenticated && !workspace.isDemo && !isDeletedRef.current) {
            scheduleWorkspaceSync(id)
        }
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
            const result = await lookupSnapshotByVersion(id, parsedVersion)
            setInspectedSnapshot(result.snapshot)
            setInspectedSource(result.source)
            if (result.source === 'cache') {
                setActionNotice({
                    type: 'warning',
                    message: `Showing cached snapshot v${parsedVersion} from local storage (server unavailable).`,
                })
            } else {
                setActionNotice(null)
            }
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
            setInspectedSource(snapshot.syncStatus === 'synced' ? 'cache' : 'local')
            return
        }

        try {
            const detailed = await fetchSnapshotByIdRemote(id, snapshot.id)
            setInspectedSnapshot(detailed)
            setInspectedSource('server')
        } catch {
            setInspectedSnapshot(snapshot)
            setInspectedSource('cache')
        }
    }

    const handleUpdateWorkspace = async (e: React.FormEvent) => {
        e.preventDefault()
        if (!canEdit) {
            setEditError('Viewers cannot edit workspace details.')
            return
        }
        setEditError(null)
        if (!editName.trim()) {
            setEditError('Workspace name is required.')
            return
        }
        if (editClientSlug.trim().length > CLIENT_SLUG_MAX_LENGTH) {
            setEditError(
                `Client slug must not exceed ${CLIENT_SLUG_MAX_LENGTH} characters.`
            )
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
        if (!canManage) {
            setDeleteError('Only workspace owners can delete a workspace.')
            return
        }
        setDeleteError(null)
        setIsDeletingWorkspace(true)
        pendingNotesRef.current = null
        pendingScrollRef.current = null
        clearTimers()
        cancelScheduledWorkspaceSync(id)
        setHasPendingChanges(false)

        try {
            await deleteWorkspaceRemote(id)
            isDeletedRef.current = true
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

    const handleManualSync = async () => {
        if (!canEdit) return
        flushPendingChanges()
        await flushSyncQueue(id)
        const latestConflicts =
            useSyncQueueStore.getState().conflictsByWorkspace[id] ?? []
        const latestQueue = useSyncQueueStore
            .getState()
            .items.filter((item) => item.workspaceId === id)

        if (latestConflicts.length > 0) {
            setActionNotice({
                type: 'warning',
                message:
                    'Sync detected a version conflict. Choose how to resolve it below.',
            })
        } else if (latestQueue.length === 0) {
            setActionNotice({
                type: 'snapshot',
                message: 'Workspace changes synced to server.',
            })
        }

        if (isAuthenticated && !workspace.isDemo) {
            void fetchRecoveryEventsRemote(id, 0)
        }
    }

    const handleResolveConflict = async (
        conflict: ConflictResponse,
        strategy: 'KEEP_SERVER' | 'KEEP_CLIENT' | 'MERGE'
    ) => {
        if (!canEdit) return
        pendingNotesRef.current = null
        pendingScrollRef.current = null
        clearTimers()
        setEditorPending(id, false)
        setHasPendingChanges(false)
        setResolvingConflictId(conflict.id)
        try {
            const defaultMergeNotes = [
                typeof conflict.serverSnapshotJson?.notes === 'string'
                    ? conflict.serverSnapshotJson.notes
                    : '',
                typeof conflict.clientSnapshotJson?.notes === 'string'
                    ? conflict.clientSnapshotJson.notes
                    : '',
            ]
                .filter(Boolean)
                .join('\n---\n')

            const mergedNotes = mergeDrafts[conflict.id] ?? defaultMergeNotes

            await resolveWorkspaceConflict(id, conflict, {
                strategy,
                mergedSnapshotJson:
                    strategy === 'MERGE'
                        ? {
                              period: normalizePeriod(
                                  conflict.clientSnapshotJson?.period ?? period
                              ),
                              notes: mergedNotes,
                              scrollY: normalizeScrollY(
                                  conflict.clientSnapshotJson?.scrollY ??
                                      session?.scrollY
                              ),
                          }
                        : undefined,
                schemaVersion: workspace.schemaVersion ?? 1,
            })

            const updatedSession =
                useWorkspaceStateStore.getState().sessions[id]
            if (updatedSession) {
                pendingNotesRef.current = null
                pendingScrollRef.current = null
                clearTimers()
                setEditorPending(id, false)
                setHasPendingChanges(false)
                setLocalNotes(updatedSession.notes)
                restoreViewportScroll(updatedSession.scrollY)
            }

            setActionNotice({
                type: 'restored',
                message: `Conflict resolved using ${strategy.replace('_', ' ').toLowerCase()}.`,
            })
            if (!workspace.isDemo) {
                void fetchSnapshotsRemote(id, 0)
                void fetchRecoveryEventsRemote(id, 0)
            }
        } catch (err) {
            if (err instanceof ConflictAlreadyResolvedError) {
                const updatedSession =
                    useWorkspaceStateStore.getState().sessions[id]
                if (updatedSession) {
                    pendingNotesRef.current = null
                    pendingScrollRef.current = null
                    clearTimers()
                    setEditorPending(id, false)
                    setHasPendingChanges(false)
                    setLocalNotes(updatedSession.notes)
                    restoreViewportScroll(updatedSession.scrollY)
                }
                setActionNotice({
                    type: 'warning',
                    message: err.message,
                })
                return
            }
            setActionNotice({
                type: 'error',
                message:
                    err instanceof Error
                        ? err.message
                        : 'Failed to resolve conflict.',
            })
        } finally {
            setResolvingConflictId(null)
        }
    }

    // Determine honest persistence badge & footer status
    let headerBadgeText = '● Local storage ready'
    let headerBadgeClass = 'bg-slate-100 text-slate-700'

    if (persistenceStatus === 'error' || persistenceError) {
        headerBadgeText = '● Save error'
        headerBadgeClass = 'bg-red-50 text-red-700'
    } else if (openConflicts.length > 0) {
        headerBadgeText = '● Sync conflict'
        headerBadgeClass = 'bg-red-50 text-red-700'
    } else if (
        hasPendingChanges ||
        persistenceStatus === 'saving' ||
        isSavingSnapshot ||
        isProcessingQueue
    ) {
        headerBadgeText =
            isSavingSnapshot || isProcessingQueue
                ? '● Syncing...'
                : '● Saving locally...'
        headerBadgeClass = 'bg-amber-50 text-amber-700'
    } else if (isAuthenticated && !isOnline) {
        headerBadgeText = hasPendingSync
            ? '● Offline (changes queued)'
            : '● Offline mode'
        headerBadgeClass = 'bg-amber-50 text-amber-700'
    } else if (isAuthenticated && hasPendingSync) {
        headerBadgeText = '● Pending sync'
        headerBadgeClass = 'bg-amber-50 text-amber-700'
    } else if (persistenceStatus === 'saved' || session?.lastSaved) {
        headerBadgeText = isAuthenticated
            ? '● Synced & saved locally'
            : '● Saved locally'
        headerBadgeClass = 'bg-green-50 text-green-700'
    }

    let footerStatusText = 'Ready to save locally'
    if (persistenceStatus === 'error' || persistenceError) {
        footerStatusText = `Local save failed: ${persistenceError ?? 'Storage unavailable'}`
    } else if (actionNotice?.type === 'error') {
        footerStatusText = actionNotice.message
    } else if (openConflicts.length > 0) {
        footerStatusText =
            'Open sync conflict detected — resolve below to resume syncing'
    } else if (hasPendingChanges) {
        footerStatusText = 'Unsaved local changes — saving...'
    } else if (persistenceStatus === 'saving') {
        footerStatusText = 'Saving to IndexedDB...'
    } else if (actionNotice) {
        footerStatusText = actionNotice.message
    } else if (isAuthenticated && hasPendingSync) {
        footerStatusText =
            !isOnline || lastSyncError
                ? 'Offline — changes queued in IndexedDB for automatic retry'
                : 'Saved to IndexedDB — pending server sync'
    } else if (persistenceStatus === 'saved' || session?.lastSaved) {
        footerStatusText = 'Changes saved to IndexedDB'
    }

    return (
        <main className="min-h-screen overflow-x-hidden bg-slate-50 p-4 sm:p-5 lg:p-8">
            <div className="mx-auto max-w-7xl">
                {/* Navigation */}
                <button
                    type="button"
                    onClick={() => {
                        flushPendingChanges()
                        navigate('/')
                    }}
                    className="mb-6 flex items-center gap-2 text-sm font-medium text-indigo-700 hover:text-indigo-800"
                >
                    <ArrowLeft size={18} aria-hidden="true" />
                    Back to Dashboard
                </button>

                {/* Demo workspace explanation */}
                {workspace.isDemo && (
                    <div
                        role="note"
                        className="mb-6 rounded-lg border border-indigo-200 bg-indigo-50/70 px-4 py-3 text-sm text-indigo-950"
                    >
                        <span className="font-semibold">
                            Interactive Demo Mode:
                        </span>{' '}
                        Analytics charts and regional tables show sample data,
                        while your selected period, Analyst Notes, scroll
                        position, and snapshots persist locally in IndexedDB.
                    </div>
                )}

                {/* Read-only notice for VIEWER role */}
                {!canEdit && (
                    <div
                        role="status"
                        className="mb-6 flex items-center gap-2 rounded-lg border border-slate-200 bg-slate-100 px-4 py-3 text-sm text-slate-700"
                    >
                        <Eye size={16} aria-hidden="true" />
                        <span>
                            Read-only access (VIEWER). Editing workspace state,
                            notes, saving, and restoring snapshots are disabled.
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

                {/* Open Sync Conflicts Resolution Panel */}
                {isAuthenticated && openConflicts.length > 0 && (
                    <section
                        aria-label="Sync Conflicts"
                        className="mb-8 space-y-4"
                    >
                        {openConflicts.map((conflict) => {
                            const serverNotes =
                                typeof conflict.serverSnapshotJson?.notes ===
                                'string'
                                    ? conflict.serverSnapshotJson.notes
                                    : ''
                            const clientNotes =
                                typeof conflict.clientSnapshotJson?.notes ===
                                'string'
                                    ? conflict.clientSnapshotJson.notes
                                    : ''
                            const defaultMerged = [serverNotes, clientNotes]
                                .filter(Boolean)
                                .join('\n---\n')
                            const mergeValue =
                                mergeDrafts[conflict.id] ?? defaultMerged
                            const isResolving =
                                resolvingConflictId === conflict.id

                            return (
                                <div
                                    key={conflict.id}
                                    role="alert"
                                    className="rounded-xl border border-red-200 bg-white p-5 shadow-sm"
                                >
                                    <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                                        <div className="flex items-center gap-2 text-red-700">
                                            <GitMerge size={18} />
                                            <h2 className="text-base font-semibold">
                                                Sync Conflict Detected (Server
                                                v{conflict.serverVersion} vs
                                                Base v
                                                {conflict.baseServerVersion})
                                            </h2>
                                        </div>
                                        <span className="rounded-full bg-red-50 px-2.5 py-0.5 text-xs font-medium text-red-700">
                                            Action required
                                        </span>
                                    </div>

                                    <div className="grid gap-4 md:grid-cols-2">
                                        <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                                            <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-slate-500">
                                                Server Version (v
                                                {conflict.serverVersion})
                                            </p>
                                            <p className="text-xs text-slate-500">
                                                Period: Last{' '}
                                                {normalizePeriod(
                                                    conflict.serverSnapshotJson
                                                        ?.period
                                                )}{' '}
                                                months · Scroll{' '}
                                                {normalizeScrollY(
                                                    conflict.serverSnapshotJson
                                                        ?.scrollY
                                                )}
                                                px
                                            </p>
                                            <p className="mt-2 whitespace-pre-wrap text-xs text-slate-800">
                                                {serverNotes || '(Empty notes)'}
                                            </p>
                                        </div>

                                        <div className="rounded-lg border border-indigo-200 bg-indigo-50/40 p-3">
                                            <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-indigo-600">
                                                Your Offline / Local Changes
                                            </p>
                                            <p className="text-xs text-slate-500">
                                                Period: Last{' '}
                                                {normalizePeriod(
                                                    conflict.clientSnapshotJson
                                                        ?.period
                                                )}{' '}
                                                months · Scroll{' '}
                                                {normalizeScrollY(
                                                    conflict.clientSnapshotJson
                                                        ?.scrollY
                                                )}
                                                px
                                            </p>
                                            <p className="mt-2 whitespace-pre-wrap text-xs text-slate-800">
                                                {clientNotes || '(Empty notes)'}
                                            </p>
                                        </div>
                                    </div>

                                    {canEdit ? (
                                        <div className="mt-4">
                                            <label
                                                htmlFor={`conflict-merge-${conflict.id}`}
                                                className="mb-1 block text-xs font-medium text-slate-700"
                                            >
                                                Merged Notes (used if you choose
                                                Merge &amp; Save)
                                            </label>
                                            <textarea
                                                id={`conflict-merge-${conflict.id}`}
                                                rows={3}
                                                value={mergeValue}
                                                onChange={(e) =>
                                                    setMergeDrafts((prev) => ({
                                                        ...prev,
                                                        [conflict.id]:
                                                            e.target.value,
                                                    }))
                                                }
                                                className="w-full rounded-lg border border-slate-300 p-2.5 text-xs outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20"
                                            />

                                            <div className="mt-3 flex flex-wrap justify-end gap-2">
                                                <button
                                                    type="button"
                                                    disabled={isResolving}
                                                    onClick={() =>
                                                        void handleResolveConflict(
                                                            conflict,
                                                            'KEEP_SERVER'
                                                        )
                                                    }
                                                    className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                                                >
                                                    Keep Server
                                                </button>
                                                <button
                                                    type="button"
                                                    disabled={isResolving}
                                                    onClick={() =>
                                                        void handleResolveConflict(
                                                            conflict,
                                                            'KEEP_CLIENT'
                                                        )
                                                    }
                                                    className="rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-1.5 text-xs font-medium text-indigo-700 hover:bg-indigo-100 disabled:opacity-50"
                                                >
                                                    Keep Local
                                                </button>
                                                <button
                                                    type="button"
                                                    disabled={isResolving}
                                                    onClick={() =>
                                                        void handleResolveConflict(
                                                            conflict,
                                                            'MERGE'
                                                        )
                                                    }
                                                    className="rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-700 disabled:opacity-50"
                                                >
                                                    {isResolving
                                                        ? 'Resolving...'
                                                        : 'Merge & Save'}
                                                </button>
                                            </div>
                                        </div>
                                    ) : (
                                        <p className="mt-3 text-xs font-medium text-slate-600">
                                            Read-only access (VIEWER): A
                                            workspace OWNER or EDITOR must
                                            resolve this conflict.
                                        </p>
                                    )}
                                </div>
                            )
                        })}
                    </section>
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

                        <p className="mt-1 text-sm text-slate-600">
                            {workspace.description}
                        </p>
                    </div>

                    <div className="flex flex-wrap items-center gap-3">
                        <span
                            className={`rounded-full px-3 py-2 text-xs font-medium ${headerBadgeClass}`}
                        >
                            {headerBadgeText}
                        </span>

                        {isAuthenticated && !isOnline && (
                            <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2.5 py-1.5 text-xs font-medium text-amber-700">
                                <WifiOff size={13} />
                                Offline
                            </span>
                        )}

                        {isAuthenticated &&
                            canEdit &&
                            hasPendingSync &&
                            openConflicts.length === 0 && (
                                <button
                                    type="button"
                                    disabled={!isOnline || isProcessingQueue}
                                    onClick={() => void handleManualSync()}
                                    className="flex items-center gap-1.5 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs font-medium text-amber-800 hover:bg-amber-100 disabled:opacity-50"
                                >
                                    <CloudUpload size={14} />
                                    {isProcessingQueue
                                        ? 'Syncing...'
                                        : 'Sync Now'}
                                </button>
                            )}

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
                            disabled={!isWorkspaceEditable}
                            onChange={(e) => handlePeriodChange(e.target.value)}
                            className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm disabled:cursor-not-allowed disabled:bg-slate-100"
                        >
                            <option value="3">Last 3 months</option>
                            <option value="6">Last 6 months</option>
                            <option value="12">Last 12 months</option>
                        </select>

                        <button
                            type="button"
                            disabled={!isWorkspaceEditable || isSavingSnapshot}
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
                <section className="mb-8 rounded-xl border bg-white p-5 shadow-sm sm:p-6">
                    <div className="mb-6 flex flex-wrap items-center justify-between gap-2">
                        <div>
                            <h2 className="mb-1 text-lg font-semibold text-slate-900">
                                Revenue Analytics
                            </h2>
                            <p className="text-sm text-slate-600">
                                Last {period} months · Sample performance window
                            </p>
                        </div>
                        <span className="rounded-md bg-slate-100 px-2.5 py-1 text-xs font-medium text-slate-700">
                            Sample preview dataset (period synced in state)
                        </span>
                    </div>

                    <div className="h-64 w-full min-w-0 sm:h-80">
                        <ResponsiveContainer
                            width="100%"
                            height="100%"
                            minWidth={0}
                        >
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
                <section className="mb-8 rounded-xl border bg-white p-5 shadow-sm sm:p-6">
                    <div className="mb-5 flex flex-wrap items-center justify-between gap-2">
                        <h2 className="text-lg font-semibold text-slate-900">
                            Regional Sales Performance
                        </h2>
                        <span className="rounded-md bg-slate-100 px-2.5 py-1 text-xs font-medium text-slate-700">
                            Sample dataset
                        </span>
                    </div>

                    <div className="overflow-x-auto">
                        <table className="w-full text-left text-sm">
                            <thead className="border-b text-slate-600">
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
                        readOnly={!isWorkspaceEditable}
                        onChange={(e) => handleNotesChange(e.target.value)}
                        placeholder={
                            hasOpenConflict
                                ? 'Resolve the active sync conflict above before editing notes...'
                                : canEdit
                                  ? 'Write your analysis, observations and important findings...'
                                  : 'Read-only workspace notes'
                        }
                        rows={5}
                        className="w-full resize-y rounded-lg border border-slate-200 p-4 text-sm outline-none focus:border-indigo-500 read-only:bg-slate-50"
                    />

                    <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
                        <span
                            data-testid="save-status-text"
                            aria-live="polite"
                            className={`text-xs ${
                                persistenceError ||
                                actionNotice?.type === 'error'
                                    ? 'text-red-700'
                                    : hasPendingChanges ||
                                        persistenceStatus === 'saving' ||
                                        actionNotice?.type === 'warning'
                                      ? 'text-amber-700'
                                      : 'text-slate-600'
                            }`}
                        >
                            {footerStatusText}
                        </span>

                        <button
                            type="button"
                            disabled={!isWorkspaceEditable || isSavingSnapshot}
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
                                    onClick={() => {
                                        void refreshRemoteHistory()
                                        if (!workspace.isDemo) {
                                            void fetchRecoveryEventsRemote(
                                                id,
                                                0
                                            )
                                        }
                                    }}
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

                                        <p className="text-xs text-slate-600">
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
                                            <p className="mt-1 truncate text-xs text-slate-500">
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

                                        {canEdit && (
                                            <button
                                                type="button"
                                                disabled={hasOpenConflict}
                                                onClick={() =>
                                                    void handleRestore(
                                                        snapshot.id
                                                    )
                                                }
                                                className="rounded-lg border border-indigo-200 px-4 py-2 text-sm text-indigo-600 hover:bg-indigo-50 disabled:cursor-not-allowed disabled:opacity-50"
                                            >
                                                Restore
                                            </button>
                                        )}
                                    </div>
                                </div>
                            ))}
                        </div>
                    )}

                    {isAuthenticated &&
                        snapshotPagination &&
                        snapshotPagination.page + 1 <
                            snapshotPagination.totalPages && (
                            <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-3 text-xs text-slate-500">
                                <span>
                                    Showing {snapshots.length} of{' '}
                                    {snapshotPagination.totalElements} snapshots
                                </span>
                                <button
                                    type="button"
                                    disabled={isLoadingSnapshots || !isOnline}
                                    onClick={() =>
                                        void fetchSnapshotsRemote(
                                            id,
                                            snapshotPagination.page + 1
                                        )
                                    }
                                    className="rounded-lg border border-slate-200 px-3 py-1.5 font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                                >
                                    {isLoadingSnapshots
                                        ? 'Loading...'
                                        : 'Load More Snapshots'}
                                </button>
                            </div>
                        )}
                </section>

                {isAuthenticated && !workspace.isDemo && (
                    <RecoveryEventsPanel
                        workspaceId={id}
                        isOnline={isOnline}
                    />
                )}
            </div>

            {/* Edit Workspace Modal */}
            <ModalDialog
                isOpen={showEditModal}
                onClose={() => setShowEditModal(false)}
                titleId="edit-workspace-modal-title"
                disableClose={isUpdatingWorkspace}
            >
                <form onSubmit={handleUpdateWorkspace}>
                    <div className="mb-5 flex items-center justify-between">
                        <h2
                            id="edit-workspace-modal-title"
                            className="text-lg font-bold text-slate-900"
                        >
                            Edit Workspace
                        </h2>
                        <button
                            type="button"
                            aria-label="Close edit modal"
                            onClick={() => setShowEditModal(false)}
                            className="rounded-lg p-1 text-slate-500 hover:bg-slate-100 hover:text-slate-800"
                        >
                            <X size={20} />
                        </button>
                    </div>

                    {editError && (
                        <div
                            id="edit-workspace-error"
                            role="alert"
                            className="mb-4 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700"
                        >
                            {editError}
                        </div>
                    )}

                    <label
                        htmlFor="edit-workspace-name"
                        className="mb-1.5 block text-sm font-medium text-slate-700"
                    >
                        Workspace name
                    </label>
                    <input
                        id="edit-workspace-name"
                        value={editName}
                        onChange={(e) => setEditName(e.target.value)}
                        required
                        maxLength={80}
                        aria-invalid={Boolean(editError)}
                        aria-describedby={
                            editError ? 'edit-workspace-error' : undefined
                        }
                        className="mb-4 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20"
                    />

                    <label
                        htmlFor="edit-client-slug"
                        className="mb-1.5 block text-sm font-medium text-slate-700"
                    >
                        Client slug
                    </label>
                    <input
                        id="edit-client-slug"
                        value={editClientSlug}
                        onChange={(e) => setEditClientSlug(e.target.value)}
                        maxLength={CLIENT_SLUG_MAX_LENGTH}
                        aria-invalid={Boolean(editError)}
                        aria-describedby={
                            editError ? 'edit-workspace-error' : undefined
                        }
                        className="mb-4 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20"
                    />

                    <label
                        htmlFor="edit-workspace-description"
                        className="mb-1.5 block text-sm font-medium text-slate-700"
                    >
                        Description
                    </label>
                    <textarea
                        id="edit-workspace-description"
                        value={editDescription}
                        onChange={(e) => setEditDescription(e.target.value)}
                        rows={2}
                        maxLength={250}
                        className="mb-6 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20"
                    />

                    <div className="flex justify-end gap-3">
                        <button
                            type="button"
                            onClick={() => setShowEditModal(false)}
                            className="rounded-lg border border-slate-200 px-4 py-2 text-sm text-slate-700 hover:bg-slate-50"
                        >
                            Cancel
                        </button>
                        <button
                            type="submit"
                            disabled={isUpdatingWorkspace}
                            className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-700 disabled:opacity-60"
                        >
                            {isUpdatingWorkspace ? 'Saving...' : 'Save Changes'}
                        </button>
                    </div>
                </form>
            </ModalDialog>

            {/* Delete Workspace Confirmation Modal */}
            <ModalDialog
                isOpen={showDeleteConfirm}
                onClose={() => setShowDeleteConfirm(false)}
                titleId="delete-workspace-modal-title"
                disableClose={isDeletingWorkspace}
            >
                <h2
                    id="delete-workspace-modal-title"
                    className="text-lg font-bold text-slate-900"
                >
                    Delete Workspace
                </h2>
                <p className="mt-2 text-sm text-slate-600">
                    Delete{' '}
                    <span className="font-semibold">{workspace.name}</span>?
                    This removes the workspace and its synced snapshot history
                    on the server.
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
                        className="rounded-lg border border-slate-200 px-4 py-2 text-sm text-slate-700 hover:bg-slate-50"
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
            </ModalDialog>

            {/* Inspect Snapshot Modal */}
            <ModalDialog
                isOpen={Boolean(inspectedSnapshot)}
                onClose={() => {
                    setInspectedSnapshot(null)
                    setInspectedSource(null)
                }}
                titleId="inspect-snapshot-modal-title"
                maxWidthClass="max-w-lg"
            >
                {inspectedSnapshot && (
                    <>
                        <div className="mb-4 flex items-center justify-between">
                            <div className="flex flex-wrap items-center gap-2">
                                <h2
                                    id="inspect-snapshot-modal-title"
                                    className="text-lg font-bold text-slate-900"
                                >
                                    Snapshot Details
                                    {inspectedSnapshot.serverVersion
                                        ? ` · v${inspectedSnapshot.serverVersion}`
                                        : ''}
                                </h2>
                                {inspectedSource && (
                                    <span
                                        className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${
                                            inspectedSource === 'server'
                                                ? 'bg-green-50 text-green-700'
                                                : inspectedSource === 'cache'
                                                  ? 'bg-amber-50 text-amber-800'
                                                  : 'bg-slate-100 text-slate-700'
                                        }`}
                                    >
                                        {inspectedSource === 'server'
                                            ? 'Live server'
                                            : inspectedSource === 'cache'
                                              ? 'Cached (Offline fallback)'
                                              : 'Local snapshot'}
                                    </span>
                                )}
                            </div>
                            <button
                                type="button"
                                aria-label="Close snapshot details"
                                onClick={() => {
                                    setInspectedSnapshot(null)
                                    setInspectedSource(null)
                                }}
                                className="rounded-lg p-1 text-slate-500 hover:bg-slate-100 hover:text-slate-800"
                            >
                                <X size={20} />
                            </button>
                        </div>

                        <dl className="space-y-2 text-sm text-slate-600">
                            <div className="flex justify-between gap-4">
                                <dt className="font-medium text-slate-600">
                                    Snapshot ID
                                </dt>
                                <dd className="truncate font-mono text-xs text-slate-800">
                                    {inspectedSnapshot.id}
                                </dd>
                            </div>
                            {inspectedSource && (
                                <div className="flex justify-between gap-4">
                                    <dt className="font-medium text-slate-600">
                                        Data Source
                                    </dt>
                                    <dd className="text-xs font-medium text-slate-800">
                                        {inspectedSource === 'server'
                                            ? 'Live server result'
                                            : inspectedSource === 'cache'
                                              ? 'Cached local fallback (server unavailable)'
                                              : 'Local IndexedDB snapshot'}
                                    </dd>
                                </div>
                            )}
                            <div className="flex justify-between gap-4">
                                <dt className="font-medium text-slate-600">
                                    Period
                                </dt>
                                <dd>
                                    Last{' '}
                                    {normalizePeriod(inspectedSnapshot.period)}{' '}
                                    months
                                </dd>
                            </div>
                            <div className="flex justify-between gap-4">
                                <dt className="font-medium text-slate-600">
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
                                <dt className="font-medium text-slate-600">
                                    Reason
                                </dt>
                                <dd>
                                    {inspectedSnapshot.reason ?? 'manual'}
                                </dd>
                            </div>
                            <div className="flex justify-between gap-4">
                                <dt className="font-medium text-slate-600">
                                    Captured At
                                </dt>
                                <dd>
                                    {new Date(
                                        inspectedSnapshot.createdAt
                                    ).toLocaleString()}
                                </dd>
                            </div>
                            <div>
                                <dt className="mb-1 font-medium text-slate-600">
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
                                onClick={() => {
                                    setInspectedSnapshot(null)
                                    setInspectedSource(null)
                                }}
                                className="rounded-lg border border-slate-200 px-4 py-2 text-sm text-slate-700 hover:bg-slate-50"
                            >
                                Close
                            </button>
                            {canEdit && (
                                <button
                                    type="button"
                                    disabled={hasOpenConflict}
                                    onClick={() => {
                                        const targetId = inspectedSnapshot.id
                                        setInspectedSnapshot(null)
                                        setInspectedSource(null)
                                        void handleRestore(targetId)
                                    }}
                                    className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-50"
                                >
                                    Restore Snapshot
                                </button>
                            )}
                        </div>
                    </>
                )}
            </ModalDialog>
        </main>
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
    const syncQueueHasHydrated = useStorageStatusStore(
        (state) => selectKeyStatus(state, SYNC_QUEUE_STORAGE_KEY).hasHydrated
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

    if (
        !workspacesHasHydrated ||
        !stateHasHydrated ||
        (isAuthenticated && !syncQueueHasHydrated) ||
        waitingForRemoteLookup
    ) {
        return (
            <main className="flex min-h-screen items-center justify-center bg-slate-50 p-6">
                <div className="rounded-xl border border-slate-200 bg-white px-6 py-5 text-sm text-slate-600 shadow-sm">
                    {waitingForRemoteLookup
                        ? 'Loading workspace from server...'
                        : 'Loading workspace from local storage...'}
                </div>
            </main>
        )
    }

    if (!workspace || !id) {
        return (
            <main className="p-6 sm:p-10">
                <h1 className="text-xl font-bold text-slate-900">
                    Workspace not found
                </h1>
                <p className="mt-2 text-sm text-slate-600">
                    {isAuthenticated && remoteError
                        ? remoteError
                        : 'The requested workspace does not exist in storage.'}
                </p>

                <button
                    type="button"
                    onClick={() => navigate('/')}
                    className="mt-4 text-sm font-medium text-indigo-700 hover:text-indigo-800"
                >
                    Back to Dashboard
                </button>
            </main>
        )
    }

    return <WorkspaceEditor key={id} id={id} workspace={workspace} />
}

export default WorkspacePage

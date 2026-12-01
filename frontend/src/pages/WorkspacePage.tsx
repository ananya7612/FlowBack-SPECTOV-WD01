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
} from '../store/workspaceStateStore'
import {
    selectKeyStatus,
    useStorageStatusStore,
} from '../store/storageStatusStore'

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
    | { type: 'error'; message: string }
    | null

interface WorkspaceEditorProps {
    id: string
    workspace: Workspace
}

function WorkspaceEditor({ id, workspace }: WorkspaceEditorProps) {
    const navigate = useNavigate()

    const session = useWorkspaceStateStore((state) => state.sessions[id])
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

    // IMPORTANT: Subscribe to the stable snapshots array.
    // Filter outside the Zustand selector to avoid infinite renders.
    const allSnapshots = useWorkspaceStateStore((state) => state.snapshots)
    const snapshots = allSnapshots.filter((item) => item.workspaceId === id)

    const [localNotes, setLocalNotes] = useState(() => session?.notes ?? '')
    const [hasPendingChanges, setHasPendingChanges] = useState(false)
    const [actionNotice, setActionNotice] = useState<ActionNotice>(null)

    const pendingNotesRef = useRef<string | null>(null)
    const pendingScrollRef = useRef<number | null>(null)
    const notesTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
    const scrollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
    const isProgrammaticScrollRef = useRef(false)
    const scrollFrameRef = useRef<number | null>(null)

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
        flushPendingChanges()
        updateSession(id, {
            period: normalizePeriod(value),
        })
        setActionNotice(null)
    }

    // Update analyst notes locally and debounce IndexedDB persistence
    const handleNotesChange = (value: string) => {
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

    // Flush latest changes and save snapshot
    const handleSave = () => {
        flushPendingChanges()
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
    }

    // Flush current edits (so safety backup captures them), restore snapshot, and restore scroll
    const handleRestore = (snapshotId: string) => {
        flushPendingChanges()
        const result = restoreSnapshot(snapshotId)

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

    // Determine honest persistence badge & footer status
    let headerBadgeText = '● Local storage ready'
    let headerBadgeClass = 'bg-slate-100 text-slate-700'

    if (persistenceStatus === 'error' || persistenceError) {
        headerBadgeText = '● Save error'
        headerBadgeClass = 'bg-red-50 text-red-700'
    } else if (hasPendingChanges || persistenceStatus === 'saving') {
        headerBadgeText = '● Saving locally...'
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
                    onClick={() => {
                        flushPendingChanges()
                        navigate('/')
                    }}
                    className="mb-6 flex items-center gap-2 text-sm text-indigo-600 hover:text-indigo-700"
                >
                    <ArrowLeft size={18} />
                    Back to Dashboard
                </button>

                {/* Storage or action error banner */}
                {(persistenceError || actionNotice?.type === 'error') && (
                    <div
                        role="alert"
                        className="mb-6 flex items-center gap-2 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700"
                    >
                        <AlertTriangle size={16} />
                        <span>
                            {actionNotice?.type === 'error'
                                ? actionNotice.message
                                : `Local persistence error: ${persistenceError}`}
                        </span>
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

                        <select
                            aria-label="Analytics period"
                            value={period}
                            onChange={(e) => handlePeriodChange(e.target.value)}
                            className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm"
                        >
                            <option value="3">Last 3 months</option>
                            <option value="6">Last 6 months</option>
                            <option value="12">Last 12 months</option>
                        </select>

                        <button
                            onClick={handleSave}
                            className="flex items-center gap-2 rounded-lg bg-indigo-600 px-4 py-2 text-sm text-white hover:bg-indigo-700"
                        >
                            <Camera size={16} />
                            Save Snapshot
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
                        onChange={(e) => handleNotesChange(e.target.value)}
                        placeholder="Write your analysis, observations and important findings..."
                        rows={5}
                        className="w-full resize-y rounded-lg border border-slate-200 p-4 text-sm outline-none focus:border-indigo-500"
                    />

                    <div className="mt-3 flex items-center justify-between">
                        <span
                            data-testid="save-status-text"
                            className={`text-xs ${
                                persistenceError ||
                                actionNotice?.type === 'error'
                                    ? 'text-red-600'
                                    : hasPendingChanges ||
                                        persistenceStatus === 'saving'
                                      ? 'text-amber-600'
                                      : 'text-slate-500'
                            }`}
                        >
                            {footerStatusText}
                        </span>

                        <button
                            onClick={handleSave}
                            className="flex items-center gap-2 rounded-lg bg-indigo-600 px-4 py-2 text-sm text-white hover:bg-indigo-700"
                        >
                            <Save size={16} />
                            Save Snapshot
                        </button>
                    </div>
                </section>

                {/* Recovery Timeline */}
                <section className="rounded-xl border bg-white p-6 shadow-sm">
                    <h2 className="mb-4 text-lg font-semibold text-slate-900">
                        Recovery Timeline
                    </h2>

                    {snapshots.length === 0 ? (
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
                                            {snapshot.reason ===
                                                'pre-restore' && (
                                                <span className="rounded-full bg-amber-50 px-2 py-0.5 text-xs font-medium text-amber-700">
                                                    Auto-backup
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

                                    <button
                                        onClick={() =>
                                            handleRestore(snapshot.id)
                                        }
                                        className="rounded-lg border border-indigo-200 px-4 py-2 text-sm text-indigo-600 hover:bg-indigo-50"
                                    >
                                        Restore
                                    </button>
                                </div>
                            ))}
                        </div>
                    )}
                </section>
            </div>
        </div>
    )
}

function WorkspacePage() {
    const { id } = useParams()
    const navigate = useNavigate()

    const workspacesHasHydrated = useStorageStatusStore(
        (state) => selectKeyStatus(state, WORKSPACES_STORAGE_KEY).hasHydrated
    )
    const stateHasHydrated = useStorageStatusStore(
        (state) => selectKeyStatus(state, STATE_ENGINE_STORAGE_KEY).hasHydrated
    )
    const workspace = useWorkspaceStore((state) =>
        state.workspaces.find((item) => item.id === id)
    )

    if (!workspacesHasHydrated || !stateHasHydrated) {
        return (
            <div className="flex min-h-screen items-center justify-center bg-slate-50 p-6">
                <div className="rounded-xl border border-slate-200 bg-white px-6 py-5 text-sm text-slate-600 shadow-sm">
                    Loading workspace from local storage...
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
                    The requested workspace does not exist in local storage.
                </p>

                <button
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

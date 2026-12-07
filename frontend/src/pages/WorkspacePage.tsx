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
    VALID_WORKFLOW_STAGES,
    buildSnapshotPayload,
    normalizeCalculations,
    normalizePendingAction,
    normalizePeriod,
    normalizeScrollY,
    normalizeSelectedComponents,
    normalizeUiPosition,
    normalizeWorkflowStage,
    resolvePayloadSchemaVersion,
    STATE_ENGINE_STORAGE_KEY,
    useWorkspaceStateStore,
    type ConflictMergeDraft,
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
import { useNavigationStore } from '../store/navigationStore'
import {
    ConflictAlreadyResolvedError,
    cancelScheduledWorkspaceSync,
    flushSyncQueue,
    hasScheduledWorkspaceSync,
    refreshOpenConflictsAndReconcile,
    resolveWorkspaceConflict,
    scheduleWorkspaceSync,
} from '../services/syncEngine'
import type {
    CalculationState,
    ConflictResponse,
    SelectedComponentsState,
    UiPositionState,
    WorkflowStage,
} from '../api/types'
import { RecoveryEventsPanel } from '../components/workspace/RecoveryEventsPanel'
import { ModalDialog } from '../components/common/ModalDialog'

const NOTES_DEBOUNCE_MS = 450
const SCROLL_THROTTLE_MS = 250
const CALC_DEBOUNCE_MS = 450
const CURSOR_DEBOUNCE_MS = 250
const EMPTY_CONFLICTS: ConflictResponse[] = []

const WORKFLOW_STAGE_LABELS: Record<WorkflowStage, string> = {
    analysis: 'Analysis',
    review: 'Review',
    ready: 'Ready',
}

function parseOptionalFiniteNumber(raw: string): number | undefined {
    const trimmed = raw.trim()
    if (!trimmed) return undefined
    const parsed = Number(trimmed)
    return Number.isFinite(parsed) ? parsed : undefined
}

function computeDerivedCalculations(
    baseRevenue: number,
    growthAdjustmentPct?: number,
    targetMarginPct?: number
): { projectedRevenue: number; estimatedMargin: number } | undefined {
    if (
        growthAdjustmentPct === undefined &&
        targetMarginPct === undefined
    ) {
        return undefined
    }
    const growth = growthAdjustmentPct ?? 0
    const margin = targetMarginPct ?? 0
    const projectedRevenue = Math.round(baseRevenue * (1 + growth / 100))
    const estimatedMargin = Math.round(projectedRevenue * (margin / 100))
    return { projectedRevenue, estimatedMargin }
}

function getOperationalSummaryParts(
    source: {
        workflowStage?: unknown
        selectedComponents?: unknown
        calculations?: unknown
        uiPosition?: unknown
        pendingAction?: unknown
    } | null | undefined
): string[] {
    if (!source) return []
    const parts: string[] = []
    const stage = normalizeWorkflowStage(source.workflowStage)
    if (stage) {
        parts.push(`Stage: ${WORKFLOW_STAGE_LABELS[stage]}`)
    }
    const components = normalizeSelectedComponents(source.selectedComponents)
    if (components?.chartMetric) {
        parts.push(
            `Chart: ${components.chartMetric === 'orders' ? 'Orders' : 'Revenue'}`
        )
    }
    if (components?.selectedRegion) {
        parts.push(`Region: ${components.selectedRegion}`)
    }
    const calc = normalizeCalculations(source.calculations)
    if (calc?.growthAdjustmentPct !== undefined) {
        parts.push(`Growth: ${calc.growthAdjustmentPct}%`)
    }
    if (calc?.targetMarginPct !== undefined) {
        parts.push(`Margin: ${calc.targetMarginPct}%`)
    }
    if (calc?.projectedRevenue !== undefined) {
        parts.push(`Projected: $${calc.projectedRevenue.toLocaleString()}`)
    }
    if (calc?.estimatedMargin !== undefined) {
        parts.push(`Est. Margin: $${calc.estimatedMargin.toLocaleString()}`)
    }
    const uiPos = normalizeUiPosition(source.uiPosition)
    if (
        uiPos?.notesSelectionStart !== undefined &&
        uiPos?.notesSelectionEnd !== undefined
    ) {
        parts.push(
            `Cursor: ${uiPos.notesSelectionStart}-${uiPos.notesSelectionEnd}`
        )
    }
    const pending = normalizePendingAction(source.pendingAction)
    if (pending) {
        parts.push(`Pending: ${pending.label || pending.type}`)
    }
    return parts
}

function buildDefaultMergeDraft(
    workspaceId: string,
    conflict: ConflictResponse
): Omit<ConflictMergeDraft, 'updatedAt'> {
    const serverPayload = buildSnapshotPayload(conflict.serverSnapshotJson)
    const clientPayload = buildSnapshotPayload(conflict.clientSnapshotJson)
    const defaultNotes = [serverPayload.notes, clientPayload.notes]
        .filter(Boolean)
        .join('\n---\n')

    const draft: Omit<ConflictMergeDraft, 'updatedAt'> = {
        workspaceId,
        notes: defaultNotes,
    }

    const mergedStage =
        clientPayload.workflowStage ?? serverPayload.workflowStage
    if (mergedStage) {
        draft.workflowStage = mergedStage
    }

    const mergedComponents = normalizeSelectedComponents({
        ...(serverPayload.selectedComponents ?? {}),
        ...(clientPayload.selectedComponents ?? {}),
    })
    if (mergedComponents) {
        draft.selectedComponents = mergedComponents
    }

    const mergedCalc = normalizeCalculations({
        ...(serverPayload.calculations ?? {}),
        ...(clientPayload.calculations ?? {}),
    })
    if (mergedCalc) {
        const mergePeriod = normalizePeriod(
            clientPayload.period ?? serverPayload.period
        )
        const baseRevenue = monthlyData
            .slice(-Number(mergePeriod))
            .reduce((sum, item) => sum + item.revenue, 0)
        const derived = computeDerivedCalculations(
            baseRevenue,
            mergedCalc.growthAdjustmentPct,
            mergedCalc.targetMarginPct
        )
        draft.calculations = {
            ...mergedCalc,
            ...(derived ?? {}),
        }
    }

    const mergedUiPos = normalizeUiPosition(
        clientPayload.uiPosition ?? serverPayload.uiPosition
    )
    if (mergedUiPos) {
        draft.uiPosition = mergedUiPos
    }

    return draft
}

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

    const persistedMergeDrafts = useWorkspaceStateStore(
        (state) => state.mergeDrafts
    )
    const setMergeDraft = useWorkspaceStateStore((state) => state.setMergeDraft)
    const clearMergeDraft = useWorkspaceStateStore(
        (state) => state.clearMergeDraft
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
    const [growthInput, setGrowthInput] = useState(() =>
        session?.calculations?.growthAdjustmentPct !== undefined
            ? String(session.calculations.growthAdjustmentPct)
            : ''
    )
    const [marginInput, setMarginInput] = useState(() =>
        session?.calculations?.targetMarginPct !== undefined
            ? String(session.calculations.targetMarginPct)
            : ''
    )
    const [pendingActionInput, setPendingActionInput] = useState(
        () => session?.pendingAction?.label ?? ''
    )
    const [hasPendingChanges, setHasPendingChanges] = useState(false)
    const [actionNotice, setActionNotice] = useState<ActionNotice>(null)
    const [syncHistoryFeedback, setSyncHistoryFeedback] = useState<{
        type: 'info' | 'error'
        message: string
    } | null>(null)
    const [isSavingSnapshot, setIsSavingSnapshot] = useState(false)
    const [cursorRestoreTick, setCursorRestoreTick] = useState(0)
    const [retryingSnapshotId, setRetryingSnapshotId] = useState<string | null>(
        null
    )
    const [resolvingConflictId, setResolvingConflictId] = useState<
        string | null
    >(null)

    // Edit workspace modal state
    const persistedEditDraft = useNavigationStore(
        (state) => state.editWorkspaceDrafts[id]
    )
    const setEditWorkspaceDraft = useNavigationStore(
        (state) => state.setEditWorkspaceDraft
    )
    const clearEditWorkspaceDraft = useNavigationStore(
        (state) => state.clearEditWorkspaceDraft
    )
    const recordRouteVisit = useNavigationStore(
        (state) => state.recordRouteVisit
    )

    const [showEditModal, setShowEditModal] = useState(false)
    const [editName, setEditName] = useState(
        () => persistedEditDraft?.name ?? workspace.name
    )
    const [editClientSlug, setEditClientSlug] = useState(
        () => persistedEditDraft?.clientSlug ?? workspace.clientSlug ?? ''
    )
    const [editDescription, setEditDescription] = useState(
        () => persistedEditDraft?.description ?? workspace.description
    )
    const [editError, setEditError] = useState<string | null>(null)
    const [isUpdatingWorkspace, setIsUpdatingWorkspace] = useState(false)

    // Record accessible workspace route visit for Resume Where You Left Off
    useEffect(() => {
        recordRouteVisit(`/workspace/${encodeURIComponent(id)}`)
    }, [id, recordRouteVisit])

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

    const notesTextareaRef = useRef<HTMLTextAreaElement | null>(null)
    const pendingRestoreCursorRef = useRef<UiPositionState | null>(null)
    const pendingNotesRef = useRef<string | null>(null)
    const pendingScrollRef = useRef<number | null>(null)
    const pendingCalcRef = useRef<{
        growthAdjustmentPct?: number
        targetMarginPct?: number
    } | null>(null)
    const pendingUiPositionRef = useRef<UiPositionState | null>(null)
    const notesTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
    const scrollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
    const calcTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
    const cursorTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
    const isProgrammaticScrollRef = useRef(false)
    const scrollFrameRef = useRef<number | null>(null)
    const lastAppliedRemoteVersionRef = useRef<number | null>(null)
    const lastSyncedOperationalKeyRef = useRef<string | null>(
        session
            ? JSON.stringify({
                calculations: session.calculations ?? null,
                pendingAction: session.pendingAction ?? null,
            })
            : null
    )
    const isDeletedRef = useRef(false)

    const period = normalizePeriod(session?.period)
    const workflowStage: WorkflowStage =
        normalizeWorkflowStage(session?.workflowStage) ?? 'analysis'
    const chartMetric: 'revenue' | 'orders' =
        session?.selectedComponents?.chartMetric === 'orders'
            ? 'orders'
            : 'revenue'
    const selectedRegion = session?.selectedComponents?.selectedRegion ?? null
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
        if (calcTimerRef.current !== null) {
            clearTimeout(calcTimerRef.current)
            calcTimerRef.current = null
        }
        if (cursorTimerRef.current !== null) {
            clearTimeout(cursorTimerRef.current)
            cursorTimerRef.current = null
        }
    }, [])

    const syncOperationalInputsFromSession = useCallback(
        (nextSession?: WorkspaceSession) => {
            setGrowthInput(
                nextSession?.calculations?.growthAdjustmentPct !== undefined
                    ? String(nextSession.calculations.growthAdjustmentPct)
                    : ''
            )
            setMarginInput(
                nextSession?.calculations?.targetMarginPct !== undefined
                    ? String(nextSession.calculations.targetMarginPct)
                    : ''
            )
            setPendingActionInput(nextSession?.pendingAction?.label ?? '')
            lastSyncedOperationalKeyRef.current = nextSession
                ? JSON.stringify({
                    calculations: nextSession.calculations ?? null,
                    pendingAction: nextSession.pendingAction ?? null,
                })
                : null
        },
        []
    )

    const restoreNotesSelectionIfActive = useCallback(
        (uiPosition?: UiPositionState) => {
            const textarea = notesTextareaRef.current
            if (!textarea) return
            // Restore cursor/selection only when Analyst Notes already holds focus
            if (document.activeElement !== textarea) return
            if (
                typeof uiPosition?.notesSelectionStart !== 'number' ||
                typeof uiPosition?.notesSelectionEnd !== 'number'
            ) {
                return
            }
            pendingRestoreCursorRef.current = uiPosition
            setCursorRestoreTick((tick) => tick + 1)
        },
        []
    )

    useEffect(() => {
        const uiPosition = pendingRestoreCursorRef.current
        if (!uiPosition) return
        pendingRestoreCursorRef.current = null
        const textarea = notesTextareaRef.current
        if (!textarea || document.activeElement !== textarea) return
        if (
            typeof uiPosition.notesSelectionStart !== 'number' ||
            typeof uiPosition.notesSelectionEnd !== 'number'
        ) {
            return
        }
        const maxLen = textarea.value.length
        const start = Math.max(
            0,
            Math.min(uiPosition.notesSelectionStart, maxLen)
        )
        const end = Math.max(
            start,
            Math.min(uiPosition.notesSelectionEnd, maxLen)
        )
        textarea.setSelectionRange(start, end)
    }, [localNotes, cursorRestoreTick])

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

    const flushPendingChanges = useCallback(
        (options?: { syncImmediately?: boolean }): boolean => {
            const syncImmediately = options?.syncImmediately === true
            const hadScheduledSync = hasScheduledWorkspaceSync(id)
            clearTimers()

            if (isDeletedRef.current) {
                cancelScheduledWorkspaceSync(id)
                pendingNotesRef.current = null
                pendingScrollRef.current = null
                pendingCalcRef.current = null
                pendingUiPositionRef.current = null
                setEditorPending(id, false)
                setHasPendingChanges(false)
                return false
            }

            const currentSession = useWorkspaceStateStore.getState().sessions[id]
            const currentPeriod = normalizePeriod(currentSession?.period)
            const baseRevenue = monthlyData
                .slice(-Number(currentPeriod))
                .reduce((sum, item) => sum + item.revenue, 0)

            const changes: Partial<WorkspaceSession> = {}
            let hasChanges = false

            if (pendingNotesRef.current !== null) {
                changes.notes = pendingNotesRef.current
                pendingNotesRef.current = null
                hasChanges = true
            }

            if (pendingScrollRef.current !== null) {
                const pendingScroll = pendingScrollRef.current
                pendingScrollRef.current = null
                const currentScroll = normalizeScrollY(currentSession?.scrollY)
                const currentUiScroll = currentSession?.uiPosition
                    ? normalizeScrollY(currentSession.uiPosition.scrollY)
                    : currentScroll
                if (
                    !currentSession ||
                    pendingScroll !== currentScroll ||
                    pendingScroll !== currentUiScroll
                ) {
                    changes.scrollY = pendingScroll
                    hasChanges = true
                }
            }

            if (pendingCalcRef.current !== null) {
                const { growthAdjustmentPct, targetMarginPct } =
                    pendingCalcRef.current
                pendingCalcRef.current = null
                const derived = computeDerivedCalculations(
                    baseRevenue,
                    growthAdjustmentPct,
                    targetMarginPct
                )
                if (derived) {
                    const nextCalc: CalculationState = {
                        ...derived,
                    }
                    if (growthAdjustmentPct !== undefined) {
                        nextCalc.growthAdjustmentPct = growthAdjustmentPct
                    }
                    if (targetMarginPct !== undefined) {
                        nextCalc.targetMarginPct = targetMarginPct
                    }
                    changes.calculations = nextCalc
                } else {
                    changes.calculations = {}
                }
                hasChanges = true
            }

            if (pendingUiPositionRef.current !== null) {
                const nextScrollY = normalizeScrollY(
                    changes.scrollY ??
                    currentSession?.scrollY ??
                    pendingUiPositionRef.current.scrollY
                )
                changes.uiPosition = {
                    ...pendingUiPositionRef.current,
                    scrollY: nextScrollY,
                }
                pendingUiPositionRef.current = null
                hasChanges = true
            } else if (
                changes.scrollY !== undefined &&
                currentSession?.uiPosition
            ) {
                changes.uiPosition = {
                    ...currentSession.uiPosition,
                    scrollY: changes.scrollY,
                }
            }

            setEditorPending(id, false)

            if (hasChanges) {
                if (changes.calculations !== undefined) {
                    lastSyncedOperationalKeyRef.current = JSON.stringify({
                        calculations:
                            Object.keys(changes.calculations).length > 0
                                ? changes.calculations
                                : null,
                        pendingAction: currentSession?.pendingAction ?? null,
                    })
                }
                updateSession(id, changes)
            }

            const isOnlineNow =
                typeof navigator === 'undefined' || navigator.onLine !== false

            if (
                isAuthenticated &&
                canEdit &&
                !workspace.isDemo &&
                (hasChanges || (syncImmediately && hadScheduledSync))
            ) {
                if (syncImmediately) {
                    cancelScheduledWorkspaceSync(id)
                    if (isOnlineNow) {
                        void flushSyncQueue(id)
                    }
                } else {
                    scheduleWorkspaceSync(id)
                }
            }

            setHasPendingChanges(false)
            return hasChanges
        },
        [
            id,
            clearTimers,
            setEditorPending,
            updateSession,
            isAuthenticated,
            canEdit,
            workspace.isDemo,
        ]
    )

    // Sync local operational inputs when hydrated/external session changes arrive without active local edits
    useEffect(() => {
        if (!session) return
        if (pendingCalcRef.current !== null) return
        const serialized = JSON.stringify({
            calculations: session.calculations ?? null,
            pendingAction: session.pendingAction ?? null,
        })
        if (serialized !== lastSyncedOperationalKeyRef.current) {
            syncOperationalInputsFromSession(session)
        }
    }, [session, syncOperationalInputsFromSession])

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
            pendingCalcRef.current === null &&
            (priorLastSaved === null ||
                updatedVersion > priorVersion ||
                lastAppliedRemoteVersionRef.current !== updatedVersion)
        ) {
            lastAppliedRemoteVersionRef.current = updatedVersion
            setLocalNotes(updatedSession.notes)
            syncOperationalInputsFromSession(updatedSession)
            restoreNotesSelectionIfActive(updatedSession.uiPosition)
            if (pendingScrollRef.current === null) {
                restoreViewportScroll(updatedSession.scrollY)
            }
        }
    }, [
        id,
        isAuthenticated,
        workspace.isDemo,
        fetchSnapshotsRemote,
        restoreViewportScroll,
        restoreNotesSelectionIfActive,
        syncOperationalInputsFromSession,
    ])

    const applyReconciledSessionToEditor = useCallback(
        (noticeMessage: string) => {
            const updatedSession = useWorkspaceStateStore.getState().sessions[id]
            if (updatedSession) {
                pendingNotesRef.current = null
                pendingScrollRef.current = null
                pendingCalcRef.current = null
                pendingUiPositionRef.current = null
                clearTimers()
                setEditorPending(id, false)
                setHasPendingChanges(false)
                lastAppliedRemoteVersionRef.current =
                    updatedSession.baseServerVersion ?? null
                setLocalNotes(updatedSession.notes)
                syncOperationalInputsFromSession(updatedSession)
                restoreNotesSelectionIfActive(updatedSession.uiPosition)
                restoreViewportScroll(updatedSession.scrollY)
            }
            setActionNotice({
                type: 'warning',
                message: noticeMessage,
            })
        },
        [
            id,
            clearTimers,
            setEditorPending,
            syncOperationalInputsFromSession,
            restoreNotesSelectionIfActive,
            restoreViewportScroll,
        ]
    )

    // Reconcile remotely resolved conflicts before fetching snapshot history when authenticated
    useEffect(() => {
        if (!isAuthenticated || workspace.isDemo) return
        let cancelled = false

        const initializeRemoteWorkspaceState = async () => {
            const { reconciledRemoteResolution } =
                await refreshOpenConflictsAndReconcile(id)
            if (cancelled) return

            if (reconciledRemoteResolution) {
                applyReconciledSessionToEditor(
                    'Active conflict was resolved on another session. Synced to latest server state.'
                )
                return
            }

            await refreshRemoteHistory()
            if (!cancelled) {
                void fetchRecoveryEventsRemote(id, 0)
            }
        }

        void initializeRemoteWorkspaceState()
        return () => {
            cancelled = true
        }
    }, [
        id,
        isAuthenticated,
        workspace.isDemo,
        applyReconciledSessionToEditor,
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
                applyReconciledSessionToEditor(
                    'Active conflict was resolved on another session. Synced to latest server state.'
                )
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
        applyReconciledSessionToEditor,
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
                        const currentSession =
                            useWorkspaceStateStore.getState().sessions[id]
                        const currentScroll = normalizeScrollY(
                            currentSession?.scrollY
                        )
                        const currentUiScroll = currentSession?.uiPosition
                            ? normalizeScrollY(currentSession.uiPosition.scrollY)
                            : currentScroll
                        if (
                            currentSession &&
                            nextScroll === currentScroll &&
                            nextScroll === currentUiScroll
                        ) {
                            return
                        }
                        if (currentSession?.uiPosition) {
                            updateSession(id, {
                                scrollY: nextScroll,
                                uiPosition: {
                                    ...currentSession.uiPosition,
                                    scrollY: nextScroll,
                                },
                            })
                        } else {
                            updateSession(id, { scrollY: nextScroll })
                        }
                        if (isAuthenticated && !workspace.isDemo) {
                            scheduleWorkspaceSync(id)
                        }
                    }
                }, SCROLL_THROTTLE_MS)
            }
        }

        window.addEventListener('scroll', handleScroll, { passive: true })

        return () => {
            window.removeEventListener('scroll', handleScroll)
        }
    }, [
        id,
        isWorkspaceEditable,
        isAuthenticated,
        workspace.isDemo,
        updateSession,
    ])

    // Flush pending edits on tab hide, page unload, or component unmount
    useEffect(() => {
        const handleVisibilityChange = () => {
            if (document.visibilityState === 'hidden') {
                flushPendingChanges({ syncImmediately: true })
            }
        }

        const handlePageHide = () => {
            flushPendingChanges({ syncImmediately: true })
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
            flushPendingChanges({ syncImmediately: true })
        }
    }, [flushPendingChanges])

    // Calculate dashboard values
    const chartData = monthlyData.slice(-Number(period))

    const totalRevenue = chartData.reduce(
        (sum, item) => sum + item.revenue,
        0
    )

    const totalOrders = chartData.reduce((sum, item) => sum + item.orders, 0)

    const parsedGrowthInput = parseOptionalFiniteNumber(growthInput)
    const parsedMarginInput = parseOptionalFiniteNumber(marginInput)
    const liveDerivedCalculations = computeDerivedCalculations(
        totalRevenue,
        parsedGrowthInput,
        parsedMarginInput
    )
    const projectedRevenueValue =
        liveDerivedCalculations?.projectedRevenue ??
        session?.calculations?.projectedRevenue
    const estimatedMarginValue =
        liveDerivedCalculations?.estimatedMargin ??
        session?.calculations?.estimatedMargin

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
        const normalizedNextPeriod = normalizePeriod(value)
        const currentSession = useWorkspaceStateStore.getState().sessions[id]
        const changes: Partial<WorkspaceSession> = {
            period: normalizedNextPeriod,
        }
        const existingCalc = normalizeCalculations(currentSession?.calculations)
        if (
            existingCalc &&
            (existingCalc.growthAdjustmentPct !== undefined ||
                existingCalc.targetMarginPct !== undefined)
        ) {
            const nextBaseRevenue = monthlyData
                .slice(-Number(normalizedNextPeriod))
                .reduce((sum, item) => sum + item.revenue, 0)
            const derived = computeDerivedCalculations(
                nextBaseRevenue,
                existingCalc.growthAdjustmentPct,
                existingCalc.targetMarginPct
            )
            const updatedCalc: CalculationState = {
                ...existingCalc,
                ...(derived ?? {}),
            }
            changes.calculations = updatedCalc
            lastSyncedOperationalKeyRef.current = JSON.stringify({
                calculations: updatedCalc,
                pendingAction: currentSession?.pendingAction ?? null,
            })
        }
        updateSession(id, changes)
        if (isAuthenticated) {
            scheduleWorkspaceSync(id)
        }
        setActionNotice(null)
    }

    const handleWorkflowStageChange = (value: string) => {
        if (!isWorkspaceEditable) return
        const normalizedStage = normalizeWorkflowStage(value)
        if (!normalizedStage) return
        flushPendingChanges()
        updateSession(id, {
            workflowStage: normalizedStage,
        })
        if (isAuthenticated) {
            scheduleWorkspaceSync(id)
        }
        setActionNotice(null)
    }

    const handleChartMetricChange = (metric: 'revenue' | 'orders') => {
        if (!isWorkspaceEditable) return
        flushPendingChanges()
        const currentComponents =
            normalizeSelectedComponents(
                useWorkspaceStateStore.getState().sessions[id]
                    ?.selectedComponents
            ) ?? {}
        const nextComponents: SelectedComponentsState = {
            ...currentComponents,
            chartMetric: metric,
            activeSection: 'analytics-chart',
        }
        updateSession(id, {
            selectedComponents: nextComponents,
        })
        if (isAuthenticated) {
            scheduleWorkspaceSync(id)
        }
        setActionNotice(null)
    }

    const handleSelectRegion = (region: string | null) => {
        if (!isWorkspaceEditable) return
        flushPendingChanges()
        const currentComponents =
            normalizeSelectedComponents(
                useWorkspaceStateStore.getState().sessions[id]
                    ?.selectedComponents
            ) ?? {}
        const nextRegion =
            region !== null && currentComponents.selectedRegion === region
                ? null
                : region
        const nextComponents: SelectedComponentsState = {
            ...currentComponents,
            selectedRegion: nextRegion,
            activeSection: 'regional-sales',
        }
        updateSession(id, {
            selectedComponents: nextComponents,
        })
        if (isAuthenticated) {
            scheduleWorkspaceSync(id)
        }
        setActionNotice(null)
    }

    const handleCalculationInputChange = (
        field: 'growth' | 'margin',
        nextRaw: string
    ) => {
        if (!isWorkspaceEditable) return
        const nextGrowthRaw = field === 'growth' ? nextRaw : growthInput
        const nextMarginRaw = field === 'margin' ? nextRaw : marginInput
        if (field === 'growth') {
            setGrowthInput(nextRaw)
        } else {
            setMarginInput(nextRaw)
        }

        const parsedGrowth = parseOptionalFiniteNumber(nextGrowthRaw)
        const parsedMargin = parseOptionalFiniteNumber(nextMarginRaw)
        pendingCalcRef.current = {
            growthAdjustmentPct: parsedGrowth,
            targetMarginPct: parsedMargin,
        }
        setEditorPending(id, true)
        setHasPendingChanges(true)
        setActionNotice(null)

        if (calcTimerRef.current !== null) {
            clearTimeout(calcTimerRef.current)
        }

        calcTimerRef.current = setTimeout(() => {
            calcTimerRef.current = null
            const pending = pendingCalcRef.current
            if (pending !== null) {
                pendingCalcRef.current = null
                const currentSession =
                    useWorkspaceStateStore.getState().sessions[id]
                const baseRevenue = monthlyData
                    .slice(-Number(normalizePeriod(currentSession?.period)))
                    .reduce((sum, item) => sum + item.revenue, 0)
                const derived = computeDerivedCalculations(
                    baseRevenue,
                    pending.growthAdjustmentPct,
                    pending.targetMarginPct
                )
                const nextCalc: CalculationState = derived
                    ? {
                        ...derived,
                        ...(pending.growthAdjustmentPct !== undefined
                            ? {
                                growthAdjustmentPct:
                                    pending.growthAdjustmentPct,
                            }
                            : {}),
                        ...(pending.targetMarginPct !== undefined
                            ? {
                                targetMarginPct: pending.targetMarginPct,
                            }
                            : {}),
                    }
                    : {}
                lastSyncedOperationalKeyRef.current = JSON.stringify({
                    calculations: derived ? nextCalc : null,
                    pendingAction: currentSession?.pendingAction ?? null,
                })
                setEditorPending(id, false)
                updateSession(id, { calculations: nextCalc })
                if (isAuthenticated) {
                    scheduleWorkspaceSync(id)
                }
            } else {
                setEditorPending(id, false)
            }
            setHasPendingChanges(false)
        }, CALC_DEBOUNCE_MS)
    }

    const handleNotesSelectionCapture = () => {
        if (!isWorkspaceEditable) return
        const textarea = notesTextareaRef.current
        if (!textarea) return
        const start = textarea.selectionStart ?? 0
        const end = textarea.selectionEnd ?? start
        const currentSession = useWorkspaceStateStore.getState().sessions[id]
        const existingUiPos = currentSession?.uiPosition
        if (
            existingUiPos?.notesSelectionStart === start &&
            existingUiPos?.notesSelectionEnd === end
        ) {
            return
        }
        pendingUiPositionRef.current = {
            scrollY: normalizeScrollY(
                pendingScrollRef.current ?? currentSession?.scrollY
            ),
            notesSelectionStart: start,
            notesSelectionEnd: end,
        }
        if (cursorTimerRef.current !== null) {
            clearTimeout(cursorTimerRef.current)
        }
        cursorTimerRef.current = setTimeout(() => {
            cursorTimerRef.current = null
            const nextPos = pendingUiPositionRef.current
            if (nextPos !== null) {
                pendingUiPositionRef.current = null
                const latestSession =
                    useWorkspaceStateStore.getState().sessions[id]
                updateSession(id, {
                    uiPosition: {
                        ...nextPos,
                        scrollY: normalizeScrollY(
                            pendingScrollRef.current ??
                            latestSession?.scrollY ??
                            nextPos.scrollY
                        ),
                    },
                })
                if (isAuthenticated) {
                    scheduleWorkspaceSync(id)
                }
            }
        }, CURSOR_DEBOUNCE_MS)
    }

    const handleSavePendingAction = () => {
        if (!isWorkspaceEditable) return
        const label = pendingActionInput.trim()
        if (!label) return
        flushPendingChanges()
        const currentSession = useWorkspaceStateStore.getState().sessions[id]
        const nextPendingAction = {
            type: 'workspace_edit',
            targetId: id,
            label,
            updatedAt: new Date().toISOString(),
        }
        lastSyncedOperationalKeyRef.current = JSON.stringify({
            calculations: currentSession?.calculations ?? null,
            pendingAction: nextPendingAction,
        })
        updateSession(id, {
            pendingAction: nextPendingAction,
        })
        if (isAuthenticated) {
            scheduleWorkspaceSync(id)
        }
        setActionNotice({
            type: 'snapshot',
            message: 'Pending workflow action saved.',
        })
    }

    const handleClearPendingAction = () => {
        if (!isWorkspaceEditable) return
        flushPendingChanges()
        const currentSession = useWorkspaceStateStore.getState().sessions[id]
        setPendingActionInput('')
        lastSyncedOperationalKeyRef.current = JSON.stringify({
            calculations: currentSession?.calculations ?? null,
            pendingAction: null,
        })
        updateSession(id, {
            pendingAction: null,
        })
        if (isAuthenticated) {
            scheduleWorkspaceSync(id)
        }
        setActionNotice({
            type: 'snapshot',
            message: 'Pending workflow action cleared.',
        })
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
        pendingCalcRef.current = null
        pendingUiPositionRef.current = null
        clearTimers()
        setEditorPending(id, false)
        setHasPendingChanges(false)
        setLocalNotes(result.snapshot.notes)
        const restoredSession = useWorkspaceStateStore.getState().sessions[id]
        if (restoredSession) {
            syncOperationalInputsFromSession(restoredSession)
            restoreNotesSelectionIfActive(
                restoredSession.uiPosition ?? result.snapshot.uiPosition
            )
        } else {
            syncOperationalInputsFromSession({
                period: result.snapshot.period,
                notes: result.snapshot.notes,
                scrollY: result.snapshot.scrollY,
                lastSaved: null,
                calculations: result.snapshot.calculations,
                pendingAction: result.snapshot.pendingAction,
            })
        }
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
            clearEditWorkspaceDraft(id)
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
        pendingCalcRef.current = null
        pendingUiPositionRef.current = null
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
        const latestSyncError = useSyncQueueStore.getState().lastSyncError
        const latestDirty = Boolean(
            useWorkspaceStateStore.getState().sessions[id]?.dirty
        )
        const currentlyOnline =
            typeof navigator === 'undefined' || navigator.onLine !== false

        if (latestConflicts.length > 0) {
            setActionNotice({
                type: 'warning',
                message:
                    'Sync detected a version conflict. Choose how to resolve it below.',
            })
        } else if (latestQueue.length === 0 && !latestDirty) {
            setActionNotice({
                type: 'snapshot',
                message: 'Workspace changes synced to server.',
            })
        } else if (!currentlyOnline) {
            setActionNotice({
                type: 'warning',
                message:
                    'Offline — changes remain queued in IndexedDB for automatic retry.',
            })
        } else {
            setActionNotice({
                type: 'error',
                message: latestSyncError
                    ? `Sync failed: ${latestSyncError}. Changes remain saved in IndexedDB.`
                    : 'Changes remain queued in IndexedDB pending server sync.',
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
        pendingCalcRef.current = null
        pendingUiPositionRef.current = null
        clearTimers()
        setEditorPending(id, false)
        setHasPendingChanges(false)
        setResolvingConflictId(conflict.id)
        try {
            const storedDraft = persistedMergeDrafts[conflict.id]
            const activeDraft =
                storedDraft && storedDraft.workspaceId === id
                    ? storedDraft
                    : buildDefaultMergeDraft(id, conflict)

            const mergePeriod = normalizePeriod(
                conflict.clientSnapshotJson?.period ??
                conflict.serverSnapshotJson?.period ??
                period
            )
            const mergePendingAction = normalizePendingAction(
                conflict.clientSnapshotJson?.pendingAction ??
                conflict.serverSnapshotJson?.pendingAction
            )
            const mergeScrollY = normalizeScrollY(
                activeDraft.uiPosition?.scrollY ??
                conflict.clientSnapshotJson?.scrollY ??
                session?.scrollY
            )
            const mergedSnapshotPayload = buildSnapshotPayload({
                period: mergePeriod,
                notes: activeDraft.notes,
                scrollY: mergeScrollY,
                workflowStage: activeDraft.workflowStage,
                selectedComponents: activeDraft.selectedComponents,
                calculations: activeDraft.calculations,
                uiPosition: activeDraft.uiPosition,
                pendingAction: mergePendingAction,
            })

            const schemaVersionForResolution =
                strategy === 'MERGE'
                    ? resolvePayloadSchemaVersion(
                        mergedSnapshotPayload,
                        workspace.schemaVersion ?? 1
                    )
                    : strategy === 'KEEP_SERVER'
                        ? resolvePayloadSchemaVersion(
                            conflict.serverSnapshotJson,
                            workspace.schemaVersion ?? 1
                        )
                        : resolvePayloadSchemaVersion(
                            conflict.clientSnapshotJson,
                            workspace.schemaVersion ?? 1
                        )

            await resolveWorkspaceConflict(id, conflict, {
                strategy,
                mergedSnapshotJson:
                    strategy === 'MERGE' ? mergedSnapshotPayload : undefined,
                schemaVersion: schemaVersionForResolution,
            })

            clearMergeDraft(conflict.id)

            const updatedSession =
                useWorkspaceStateStore.getState().sessions[id]
            if (updatedSession) {
                pendingNotesRef.current = null
                pendingScrollRef.current = null
                pendingCalcRef.current = null
                pendingUiPositionRef.current = null
                clearTimers()
                setEditorPending(id, false)
                setHasPendingChanges(false)
                setLocalNotes(updatedSession.notes)
                syncOperationalInputsFromSession(updatedSession)
                restoreNotesSelectionIfActive(updatedSession.uiPosition)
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
                applyReconciledSessionToEditor(err.message)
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
                        flushPendingChanges({ syncImmediately: true })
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
                            className={`mb-6 flex items-center gap-2 rounded-lg border px-4 py-3 text-sm ${actionNotice?.type === 'warning'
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
                    <div
                        role="alert"
                        className="mb-6 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800"
                    >
                        <div className="flex items-center gap-2">
                            <AlertTriangle size={16} aria-hidden="true" />
                            <span>
                                Snapshot sync warning: {snapshotSyncError}.
                                Local changes remain preserved.
                            </span>
                        </div>
                        <button
                            type="button"
                            disabled={isLoadingSnapshots}
                            onClick={() => void refreshRemoteHistory()}
                            className="rounded-md border border-amber-300 bg-white px-3 py-1 text-xs font-medium text-amber-900 hover:bg-amber-100 disabled:opacity-50"
                        >
                            {isLoadingSnapshots
                                ? 'Retrying...'
                                : 'Retry Cloud Recovery'}
                        </button>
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
                            const storedDraft = persistedMergeDrafts[conflict.id]
                            const activeDraft =
                                storedDraft && storedDraft.workspaceId === id
                                    ? storedDraft
                                    : buildDefaultMergeDraft(id, conflict)
                            const serverOpParts = getOperationalSummaryParts(
                                conflict.serverSnapshotJson
                            )
                            const clientOpParts = getOperationalSummaryParts(
                                conflict.clientSnapshotJson
                            )
                            const mergePeriod = normalizePeriod(
                                conflict.clientSnapshotJson?.period ??
                                conflict.serverSnapshotJson?.period ??
                                period
                            )
                            const mergeBaseRevenue = monthlyData
                                .slice(-Number(mergePeriod))
                                .reduce((sum, item) => sum + item.revenue, 0)

                            const updateDraft = (
                                patch: Partial<
                                    Omit<
                                        ConflictMergeDraft,
                                        'workspaceId' | 'updatedAt'
                                    >
                                >
                            ) => {
                                const nextDraft: Omit<
                                    ConflictMergeDraft,
                                    'updatedAt'
                                > = {
                                    workspaceId: id,
                                    notes:
                                        patch.notes !== undefined
                                            ? patch.notes
                                            : activeDraft.notes,
                                }
                                const nextStage =
                                    'workflowStage' in patch
                                        ? patch.workflowStage
                                        : activeDraft.workflowStage
                                if (nextStage) {
                                    nextDraft.workflowStage = nextStage
                                }
                                const nextComponents =
                                    'selectedComponents' in patch
                                        ? normalizeSelectedComponents(
                                            patch.selectedComponents
                                        )
                                        : activeDraft.selectedComponents
                                if (nextComponents) {
                                    nextDraft.selectedComponents =
                                        nextComponents
                                }
                                const nextCalc =
                                    'calculations' in patch
                                        ? normalizeCalculations(
                                            patch.calculations
                                        )
                                        : activeDraft.calculations
                                if (nextCalc) {
                                    nextDraft.calculations = nextCalc
                                }
                                const nextUiPos =
                                    'uiPosition' in patch
                                        ? normalizeUiPosition(patch.uiPosition)
                                        : activeDraft.uiPosition
                                if (nextUiPos) {
                                    nextDraft.uiPosition = nextUiPos
                                }
                                setMergeDraft(conflict.id, nextDraft)
                            }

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
                                            {serverOpParts.length > 0 && (
                                                <p className="mt-1 text-xs font-medium text-slate-600">
                                                    {serverOpParts.join(' · ')}
                                                </p>
                                            )}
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
                                            {clientOpParts.length > 0 && (
                                                <p className="mt-1 text-xs font-medium text-indigo-700">
                                                    {clientOpParts.join(' · ')}
                                                </p>
                                            )}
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
                                                value={activeDraft.notes}
                                                onChange={(e) =>
                                                    updateDraft({
                                                        notes: e.target.value,
                                                    })
                                                }
                                                className="w-full rounded-lg border border-slate-300 p-2.5 text-xs outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20"
                                            />

                                            <div className="mt-3 grid gap-3 rounded-lg border border-slate-200 bg-slate-50 p-3 sm:grid-cols-2 lg:grid-cols-5">
                                                <div>
                                                    <label
                                                        htmlFor={`conflict-merge-stage-${conflict.id}`}
                                                        className="mb-1 block text-xs font-medium text-slate-700"
                                                    >
                                                        Merged workflow stage
                                                    </label>
                                                    <select
                                                        id={`conflict-merge-stage-${conflict.id}`}
                                                        value={
                                                            activeDraft.workflowStage ??
                                                            ''
                                                        }
                                                        onChange={(e) =>
                                                            updateDraft({
                                                                workflowStage:
                                                                    normalizeWorkflowStage(
                                                                        e.target
                                                                            .value
                                                                    ),
                                                            })
                                                        }
                                                        className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs outline-none focus:border-indigo-500"
                                                    >
                                                        <option value="">
                                                            Unset
                                                        </option>
                                                        {VALID_WORKFLOW_STAGES.map(
                                                            (stage) => (
                                                                <option
                                                                    key={stage}
                                                                    value={
                                                                        stage
                                                                    }
                                                                >
                                                                    {
                                                                        WORKFLOW_STAGE_LABELS[
                                                                        stage
                                                                        ]
                                                                    }
                                                                </option>
                                                            )
                                                        )}
                                                    </select>
                                                </div>

                                                <div>
                                                    <label
                                                        htmlFor={`conflict-merge-metric-${conflict.id}`}
                                                        className="mb-1 block text-xs font-medium text-slate-700"
                                                    >
                                                        Merged chart metric
                                                    </label>
                                                    <select
                                                        id={`conflict-merge-metric-${conflict.id}`}
                                                        value={
                                                            activeDraft
                                                                .selectedComponents
                                                                ?.chartMetric ??
                                                            ''
                                                        }
                                                        onChange={(e) => {
                                                            const nextMetric =
                                                                e.target
                                                                    .value ===
                                                                    'revenue' ||
                                                                    e.target
                                                                        .value ===
                                                                    'orders'
                                                                    ? e.target
                                                                        .value
                                                                    : undefined
                                                            updateDraft({
                                                                selectedComponents:
                                                                {
                                                                    ...(activeDraft.selectedComponents ??
                                                                        {}),
                                                                    chartMetric:
                                                                        nextMetric,
                                                                },
                                                            })
                                                        }}
                                                        className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs outline-none focus:border-indigo-500"
                                                    >
                                                        <option value="">
                                                            Unset
                                                        </option>
                                                        <option value="revenue">
                                                            Revenue
                                                        </option>
                                                        <option value="orders">
                                                            Orders
                                                        </option>
                                                    </select>
                                                </div>

                                                <div>
                                                    <label
                                                        htmlFor={`conflict-merge-region-${conflict.id}`}
                                                        className="mb-1 block text-xs font-medium text-slate-700"
                                                    >
                                                        Merged selected region
                                                    </label>
                                                    <select
                                                        id={`conflict-merge-region-${conflict.id}`}
                                                        value={
                                                            activeDraft
                                                                .selectedComponents
                                                                ?.selectedRegion ??
                                                            ''
                                                        }
                                                        onChange={(e) => {
                                                            const nextRegion =
                                                                e.target.value ||
                                                                undefined
                                                            updateDraft({
                                                                selectedComponents:
                                                                {
                                                                    ...(activeDraft.selectedComponents ??
                                                                        {}),
                                                                    selectedRegion:
                                                                        nextRegion ??
                                                                        null,
                                                                },
                                                            })
                                                        }}
                                                        className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs outline-none focus:border-indigo-500"
                                                    >
                                                        <option value="">
                                                            None
                                                        </option>
                                                        {sales.map((item) => (
                                                            <option
                                                                key={
                                                                    item.region
                                                                }
                                                                value={
                                                                    item.region
                                                                }
                                                            >
                                                                {item.region}
                                                            </option>
                                                        ))}
                                                    </select>
                                                </div>

                                                <div>
                                                    <label
                                                        htmlFor={`conflict-merge-growth-${conflict.id}`}
                                                        className="mb-1 block text-xs font-medium text-slate-700"
                                                    >
                                                        Merged growth (%)
                                                    </label>
                                                    <input
                                                        id={`conflict-merge-growth-${conflict.id}`}
                                                        type="number"
                                                        step="0.1"
                                                        value={
                                                            activeDraft
                                                                .calculations
                                                                ?.growthAdjustmentPct ??
                                                            ''
                                                        }
                                                        onChange={(e) => {
                                                            const nextGrowth =
                                                                parseOptionalFiniteNumber(
                                                                    e.target
                                                                        .value
                                                                )
                                                            const currentMargin =
                                                                activeDraft
                                                                    .calculations
                                                                    ?.targetMarginPct
                                                            const derived =
                                                                computeDerivedCalculations(
                                                                    mergeBaseRevenue,
                                                                    nextGrowth,
                                                                    currentMargin
                                                                )
                                                            updateDraft({
                                                                calculations:
                                                                    derived
                                                                        ? {
                                                                            ...derived,
                                                                            ...(nextGrowth !==
                                                                                undefined
                                                                                ? {
                                                                                    growthAdjustmentPct:
                                                                                        nextGrowth,
                                                                                }
                                                                                : {}),
                                                                            ...(currentMargin !==
                                                                                undefined
                                                                                ? {
                                                                                    targetMarginPct:
                                                                                        currentMargin,
                                                                                }
                                                                                : {}),
                                                                        }
                                                                        : undefined,
                                                            })
                                                        }}
                                                        className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs outline-none focus:border-indigo-500"
                                                    />
                                                </div>

                                                <div>
                                                    <label
                                                        htmlFor={`conflict-merge-margin-${conflict.id}`}
                                                        className="mb-1 block text-xs font-medium text-slate-700"
                                                    >
                                                        Merged margin (%)
                                                    </label>
                                                    <input
                                                        id={`conflict-merge-margin-${conflict.id}`}
                                                        type="number"
                                                        step="0.1"
                                                        value={
                                                            activeDraft
                                                                .calculations
                                                                ?.targetMarginPct ??
                                                            ''
                                                        }
                                                        onChange={(e) => {
                                                            const nextMargin =
                                                                parseOptionalFiniteNumber(
                                                                    e.target
                                                                        .value
                                                                )
                                                            const currentGrowth =
                                                                activeDraft
                                                                    .calculations
                                                                    ?.growthAdjustmentPct
                                                            const derived =
                                                                computeDerivedCalculations(
                                                                    mergeBaseRevenue,
                                                                    currentGrowth,
                                                                    nextMargin
                                                                )
                                                            updateDraft({
                                                                calculations:
                                                                    derived
                                                                        ? {
                                                                            ...derived,
                                                                            ...(currentGrowth !==
                                                                                undefined
                                                                                ? {
                                                                                    growthAdjustmentPct:
                                                                                        currentGrowth,
                                                                                }
                                                                                : {}),
                                                                            ...(nextMargin !==
                                                                                undefined
                                                                                ? {
                                                                                    targetMarginPct:
                                                                                        nextMargin,
                                                                                }
                                                                                : {}),
                                                                        }
                                                                        : undefined,
                                                            })
                                                        }}
                                                        className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs outline-none focus:border-indigo-500"
                                                    />
                                                </div>
                                            </div>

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
                            <div className="flex items-center gap-1.5">
                                <button
                                    type="button"
                                    onClick={() => {
                                        const latestDraft =
                                            useNavigationStore.getState()
                                                .editWorkspaceDrafts[id]
                                        setEditName(
                                            latestDraft?.name ?? workspace.name
                                        )
                                        setEditClientSlug(
                                            latestDraft?.clientSlug ??
                                            workspace.clientSlug ??
                                            ''
                                        )
                                        setEditDescription(
                                            latestDraft?.description ??
                                            workspace.description
                                        )
                                        setEditError(null)
                                        setShowEditModal(true)
                                    }}
                                    className="flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
                                >
                                    <Pencil size={14} />
                                    Edit
                                </button>
                                {persistedEditDraft && (
                                    <span className="rounded-full bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-800">
                                        Draft
                                    </span>
                                )}
                            </div>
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
                            aria-label="Workflow stage"
                            value={workflowStage}
                            disabled={!isWorkspaceEditable}
                            onChange={(e) =>
                                handleWorkflowStageChange(e.target.value)
                            }
                            className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm disabled:cursor-not-allowed disabled:bg-slate-100"
                        >
                            {VALID_WORKFLOW_STAGES.map((stage) => (
                                <option key={stage} value={stage}>
                                    Stage: {WORKFLOW_STAGE_LABELS[stage]}
                                </option>
                            ))}
                        </select>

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

                {/* Pending Workflow Action Banner */}
                {session?.pendingAction && (
                    <section
                        role="status"
                        aria-label="Pending workflow action"
                        className="mb-8 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50/70 px-5 py-3.5 text-sm text-amber-950"
                    >
                        <div className="flex flex-wrap items-center gap-2">
                            <span className="rounded-full bg-amber-100 px-2.5 py-0.5 text-xs font-semibold text-amber-800">
                                Pending Follow-up
                            </span>
                            <span className="text-xs font-medium text-amber-800">
                                ({session.pendingAction.type})
                            </span>
                            <span className="font-medium">
                                {session.pendingAction.label ||
                                    'Unfinished workflow action'}
                            </span>
                        </div>
                        <button
                            type="button"
                            disabled={!isWorkspaceEditable}
                            onClick={handleClearPendingAction}
                            className="rounded-lg border border-amber-300 bg-white px-3 py-1.5 text-xs font-medium text-amber-800 hover:bg-amber-100 disabled:cursor-not-allowed disabled:opacity-50"
                        >
                            Clear Pending Action
                        </button>
                    </section>
                )}

                {/* Scenario Calculations */}
                <section
                    aria-label="Scenario Calculations"
                    className="mb-8 rounded-xl border bg-white p-5 shadow-sm sm:p-6"
                >
                    <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                        <div>
                            <h2 className="text-lg font-semibold text-slate-900">
                                Scenario Calculations
                            </h2>
                            <p className="text-xs text-slate-600">
                                Enter scenario assumptions below; derived values
                                update automatically without overwriting your
                                inputs.
                            </p>
                        </div>
                    </div>

                    <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
                        <div>
                            <label
                                htmlFor="calc-growth-adjustment"
                                className="mb-1 block text-xs font-medium text-slate-700"
                            >
                                Growth adjustment (%)
                            </label>
                            <input
                                id="calc-growth-adjustment"
                                type="number"
                                step="0.1"
                                value={growthInput}
                                disabled={!isWorkspaceEditable}
                                onChange={(e) =>
                                    handleCalculationInputChange(
                                        'growth',
                                        e.target.value
                                    )
                                }
                                placeholder="e.g. 12.5"
                                className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm outline-none focus:border-indigo-500 disabled:cursor-not-allowed disabled:bg-slate-100"
                            />
                        </div>

                        <div>
                            <label
                                htmlFor="calc-target-margin"
                                className="mb-1 block text-xs font-medium text-slate-700"
                            >
                                Target margin (%)
                            </label>
                            <input
                                id="calc-target-margin"
                                type="number"
                                step="0.1"
                                value={marginInput}
                                disabled={!isWorkspaceEditable}
                                onChange={(e) =>
                                    handleCalculationInputChange(
                                        'margin',
                                        e.target.value
                                    )
                                }
                                placeholder="e.g. 24"
                                className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm outline-none focus:border-indigo-500 disabled:cursor-not-allowed disabled:bg-slate-100"
                            />
                        </div>

                        <div className="rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2.5">
                            <p className="text-xs font-medium text-slate-500">
                                Projected Revenue (Derived)
                            </p>
                            <output
                                aria-label="Projected Revenue"
                                className="mt-1 block text-lg font-semibold text-slate-900"
                            >
                                {projectedRevenueValue !== undefined
                                    ? `$${projectedRevenueValue.toLocaleString()}`
                                    : '—'}
                            </output>
                        </div>

                        <div className="rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2.5">
                            <p className="text-xs font-medium text-slate-500">
                                Estimated Margin (Derived)
                            </p>
                            <output
                                aria-label="Estimated Margin"
                                className="mt-1 block text-lg font-semibold text-slate-900"
                            >
                                {estimatedMarginValue !== undefined
                                    ? `$${estimatedMarginValue.toLocaleString()}`
                                    : '—'}
                            </output>
                        </div>
                    </div>
                </section>

                {/* Revenue / Orders Chart */}
                <section className="mb-8 rounded-xl border bg-white p-5 shadow-sm sm:p-6">
                    <div className="mb-6 flex flex-wrap items-center justify-between gap-2">
                        <div>
                            <h2 className="mb-1 text-lg font-semibold text-slate-900">
                                {chartMetric === 'orders'
                                    ? 'Order Volume Analytics'
                                    : 'Revenue Analytics'}
                            </h2>
                            <p className="text-sm text-slate-600">
                                Last {period} months · Sample performance window
                            </p>
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                            <div
                                role="group"
                                aria-label="Chart metric"
                                className="inline-flex rounded-lg border border-slate-200 bg-slate-50 p-0.5"
                            >
                                <button
                                    type="button"
                                    aria-pressed={chartMetric === 'revenue'}
                                    disabled={!isWorkspaceEditable}
                                    onClick={() =>
                                        handleChartMetricChange('revenue')
                                    }
                                    className={`rounded-md px-2.5 py-1 text-xs font-medium transition ${chartMetric === 'revenue'
                                        ? 'bg-indigo-600 text-white'
                                        : 'text-slate-600 hover:text-slate-900'
                                        } disabled:cursor-not-allowed disabled:opacity-50`}
                                >
                                    Revenue
                                </button>
                                <button
                                    type="button"
                                    aria-pressed={chartMetric === 'orders'}
                                    disabled={!isWorkspaceEditable}
                                    onClick={() =>
                                        handleChartMetricChange('orders')
                                    }
                                    className={`rounded-md px-2.5 py-1 text-xs font-medium transition ${chartMetric === 'orders'
                                        ? 'bg-indigo-600 text-white'
                                        : 'text-slate-600 hover:text-slate-900'
                                        } disabled:cursor-not-allowed disabled:opacity-50`}
                                >
                                    Orders
                                </button>
                            </div>
                            <span className="rounded-md bg-slate-100 px-2.5 py-1 text-xs font-medium text-slate-700">
                                Sample preview dataset (period synced in state)
                            </span>
                        </div>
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
                                        chartMetric === 'orders'
                                            ? `${Number(value).toLocaleString()} orders`
                                            : `$${Number(value).toLocaleString()}`
                                    }
                                />

                                <Line
                                    type="monotone"
                                    dataKey={chartMetric}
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
                        <div className="flex flex-wrap items-center gap-2">
                            <h2 className="text-lg font-semibold text-slate-900">
                                Regional Sales Performance
                            </h2>
                            {selectedRegion && (
                                <span className="rounded-full bg-indigo-50 px-2.5 py-0.5 text-xs font-medium text-indigo-700">
                                    Selected region: {selectedRegion}
                                </span>
                            )}
                        </div>
                        <div className="flex items-center gap-2">
                            {selectedRegion && (
                                <button
                                    type="button"
                                    disabled={!isWorkspaceEditable}
                                    onClick={() => handleSelectRegion(null)}
                                    className="rounded-md border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-600 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
                                >
                                    Clear selection
                                </button>
                            )}
                            <span className="rounded-md bg-slate-100 px-2.5 py-1 text-xs font-medium text-slate-700">
                                Sample dataset
                            </span>
                        </div>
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
                                {sales.map((item) => {
                                    const isSelected =
                                        selectedRegion === item.region
                                    return (
                                        <tr
                                            key={item.region}
                                            className={`border-b last:border-0 ${isSelected
                                                ? 'bg-indigo-50/70'
                                                : ''
                                                }`}
                                        >
                                            <td className="py-3 font-medium">
                                                <button
                                                    type="button"
                                                    aria-pressed={isSelected}
                                                    disabled={
                                                        !isWorkspaceEditable
                                                    }
                                                    onClick={() =>
                                                        handleSelectRegion(
                                                            item.region
                                                        )
                                                    }
                                                    className={`rounded-md px-2.5 py-1 text-left text-sm font-medium transition ${isSelected
                                                        ? 'bg-indigo-600 text-white'
                                                        : 'text-slate-900 hover:bg-slate-100'
                                                        } disabled:cursor-not-allowed disabled:opacity-60`}
                                                >
                                                    {item.region}
                                                </button>
                                            </td>

                                            <td className="py-4">
                                                {item.revenue}
                                            </td>

                                            <td className="py-4 text-green-600">
                                                {item.growth}
                                            </td>
                                        </tr>
                                    )
                                })}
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
                        ref={notesTextareaRef}
                        aria-label="Analyst Notes"
                        value={localNotes}
                        readOnly={!isWorkspaceEditable}
                        onChange={(e) => handleNotesChange(e.target.value)}
                        onSelect={handleNotesSelectionCapture}
                        onKeyUp={handleNotesSelectionCapture}
                        onMouseUp={handleNotesSelectionCapture}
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

                    <div className="mt-4 flex flex-wrap items-end gap-2 rounded-lg border border-slate-200 bg-slate-50 p-3">
                        <div className="min-w-[200px] flex-1">
                            <label
                                htmlFor="pending-action-note"
                                className="mb-1 block text-xs font-medium text-slate-700"
                            >
                                Pending workflow action
                            </label>
                            <input
                                id="pending-action-note"
                                type="text"
                                value={pendingActionInput}
                                disabled={!isWorkspaceEditable}
                                onChange={(e) =>
                                    setPendingActionInput(e.target.value)
                                }
                                placeholder="e.g. Review North region margin before sign-off"
                                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs outline-none focus:border-indigo-500 disabled:cursor-not-allowed disabled:bg-slate-100"
                            />
                        </div>
                        <button
                            type="button"
                            disabled={
                                !isWorkspaceEditable ||
                                !pendingActionInput.trim()
                            }
                            onClick={handleSavePendingAction}
                            className="rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-1.5 text-xs font-medium text-indigo-700 hover:bg-indigo-100 disabled:cursor-not-allowed disabled:opacity-50"
                        >
                            {session?.pendingAction
                                ? 'Update Pending Action'
                                : 'Flag Pending Action'}
                        </button>
                        {session?.pendingAction && (
                            <button
                                type="button"
                                disabled={!isWorkspaceEditable}
                                onClick={handleClearPendingAction}
                                className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-50"
                            >
                                Clear
                            </button>
                        )}
                    </div>

                    <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
                        <span
                            data-testid="save-status-text"
                            aria-live="polite"
                            className={`text-xs ${persistenceError ||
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
                                        setSyncHistoryFeedback(null)
                                        void (async () => {
                                            await Promise.all([
                                                refreshRemoteHistory(),
                                                !workspace.isDemo
                                                    ? fetchRecoveryEventsRemote(
                                                          id,
                                                          0
                                                      )
                                                    : Promise.resolve(),
                                            ])
                                            const stateAfter =
                                                useWorkspaceStateStore.getState()
                                            const syncErr =
                                                stateAfter.snapshotSyncError
                                            if (syncErr) {
                                                setSyncHistoryFeedback({
                                                    type: 'error',
                                                    message: `Sync history refresh failed: ${syncErr}`,
                                                })
                                                return
                                            }
                                            const latestWsVer = useWorkspaceStore
                                                .getState()
                                                .workspaces.find(
                                                    (w) => w.id === id
                                                )?.currentServerVersion
                                            const syncedCount =
                                                stateAfter.snapshots.filter(
                                                    (s) => s.workspaceId === id
                                                ).length
                                            setSyncHistoryFeedback({
                                                type: 'info',
                                                message:
                                                    typeof latestWsVer ===
                                                    'number'
                                                        ? `History synced (${syncedCount} snapshot${syncedCount === 1 ? '' : 's'}, Server v${latestWsVer}).`
                                                        : 'Snapshot history refreshed.',
                                            })
                                        })()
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

                    {syncHistoryFeedback && (
                        <p
                            role="status"
                            className={`mb-4 rounded-lg border px-3 py-2 text-xs ${
                                syncHistoryFeedback.type === 'error'
                                    ? 'border-red-200 bg-red-50 text-red-700'
                                    : 'border-slate-200 bg-slate-50 text-slate-600'
                            }`}
                        >
                            {syncHistoryFeedback.message}
                        </p>
                    )}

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

                                        {getOperationalSummaryParts(snapshot)
                                            .length > 0 && (
                                                <p className="mt-1 text-xs font-medium text-indigo-700">
                                                    {getOperationalSummaryParts(
                                                        snapshot
                                                    ).join(' · ')}
                                                </p>
                                            )}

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

                    {persistedEditDraft && (
                        <div className="mb-4 flex items-center justify-between gap-2 rounded-lg border border-indigo-200 bg-indigo-50/70 px-3 py-2 text-xs text-indigo-900">
                            <span>Unfinished draft saved locally</span>
                            <button
                                type="button"
                                onClick={() => {
                                    clearEditWorkspaceDraft(id)
                                    setEditName(workspace.name)
                                    setEditClientSlug(
                                        workspace.clientSlug ?? ''
                                    )
                                    setEditDescription(workspace.description)
                                    setEditError(null)
                                }}
                                className="font-semibold text-indigo-700 hover:text-indigo-900"
                            >
                                Discard Draft
                            </button>
                        </div>
                    )}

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
                        onChange={(e) => {
                            const nextName = e.target.value
                            setEditName(nextName)
                            setEditWorkspaceDraft(id, {
                                name: nextName,
                                clientSlug: editClientSlug,
                                description: editDescription,
                            })
                        }}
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
                        onChange={(e) => {
                            const nextSlug = e.target.value
                            setEditClientSlug(nextSlug)
                            setEditWorkspaceDraft(id, {
                                name: editName,
                                clientSlug: nextSlug,
                                description: editDescription,
                            })
                        }}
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
                        onChange={(e) => {
                            const nextDescription = e.target.value
                            setEditDescription(nextDescription)
                            setEditWorkspaceDraft(id, {
                                name: editName,
                                clientSlug: editClientSlug,
                                description: nextDescription,
                            })
                        }}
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
                                        className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${inspectedSource === 'server'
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
                            {inspectedSnapshot.workflowStage && (
                                <div className="flex justify-between gap-4">
                                    <dt className="font-medium text-slate-600">
                                        Workflow Stage
                                    </dt>
                                    <dd>
                                        {
                                            WORKFLOW_STAGE_LABELS[
                                            inspectedSnapshot.workflowStage
                                            ]
                                        }
                                    </dd>
                                </div>
                            )}
                            {inspectedSnapshot.selectedComponents && (
                                <div className="flex justify-between gap-4">
                                    <dt className="font-medium text-slate-600">
                                        Selected Views
                                    </dt>
                                    <dd className="text-right">
                                        {[
                                            inspectedSnapshot.selectedComponents
                                                .chartMetric
                                                ? `Chart: ${inspectedSnapshot
                                                    .selectedComponents
                                                    .chartMetric ===
                                                    'orders'
                                                    ? 'Orders'
                                                    : 'Revenue'
                                                }`
                                                : null,
                                            inspectedSnapshot.selectedComponents
                                                .selectedRegion
                                                ? `Region: ${inspectedSnapshot.selectedComponents.selectedRegion}`
                                                : null,
                                        ]
                                            .filter(Boolean)
                                            .join(' · ') || 'Default'}
                                    </dd>
                                </div>
                            )}
                            {inspectedSnapshot.calculations && (
                                <div className="flex justify-between gap-4">
                                    <dt className="font-medium text-slate-600">
                                        Calculations
                                    </dt>
                                    <dd className="text-right text-xs">
                                        {[
                                            inspectedSnapshot.calculations
                                                .growthAdjustmentPct !==
                                                undefined
                                                ? `Growth ${inspectedSnapshot.calculations.growthAdjustmentPct}%`
                                                : null,
                                            inspectedSnapshot.calculations
                                                .targetMarginPct !== undefined
                                                ? `Margin ${inspectedSnapshot.calculations.targetMarginPct}%`
                                                : null,
                                            inspectedSnapshot.calculations
                                                .projectedRevenue !== undefined
                                                ? `Projected $${inspectedSnapshot.calculations.projectedRevenue.toLocaleString()}`
                                                : null,
                                            inspectedSnapshot.calculations
                                                .estimatedMargin !== undefined
                                                ? `Est. Margin $${inspectedSnapshot.calculations.estimatedMargin.toLocaleString()}`
                                                : null,
                                        ]
                                            .filter(Boolean)
                                            .join(' · ')}
                                    </dd>
                                </div>
                            )}
                            {inspectedSnapshot.uiPosition && (
                                <div className="flex justify-between gap-4">
                                    <dt className="font-medium text-slate-600">
                                        Cursor Selection
                                    </dt>
                                    <dd>
                                        {inspectedSnapshot.uiPosition
                                            .notesSelectionStart ?? 0}
                                        –
                                        {inspectedSnapshot.uiPosition
                                            .notesSelectionEnd ?? 0}
                                    </dd>
                                </div>
                            )}
                            {inspectedSnapshot.pendingAction && (
                                <div className="flex justify-between gap-4">
                                    <dt className="font-medium text-slate-600">
                                        Pending Action
                                    </dt>
                                    <dd className="text-right">
                                        {inspectedSnapshot.pendingAction.label ||
                                            inspectedSnapshot.pendingAction
                                                .type}
                                    </dd>
                                </div>
                            )}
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

    const isMissingAfterHydration =
        workspacesHasHydrated &&
        stateHasHydrated &&
        (!isAuthenticated || syncQueueHasHydrated) &&
        !waitingForRemoteLookup &&
        (!workspace || !id)

    useEffect(() => {
        if (!isMissingAfterHydration || !id) return
        const navState = useNavigationStore.getState()
        if (navState.lastWorkspaceId === id) {
            navState.clearLastVisitedWorkspace()
        }
    }, [isMissingAfterHydration, id])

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

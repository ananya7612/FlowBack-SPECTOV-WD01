import { create } from 'zustand'
import { persist, createJSONStorage } from 'zustand/middleware'
import {
    flushPendingStorageOperations,
    getActiveStorageScope,
    indexedDbStorage,
    runWithPersistenceSuppressed,
} from './indexedDbStorage'
import { useStorageStatusStore } from './storageStatusStore'
import { snapshotsApi } from '../api/snapshots'
import { recoveryEventsApi } from '../api/recoveryEvents'
import { ApiError } from '../api/client'
import type {
    CalculationState,
    PendingActionMetadata,
    RecoveryEventResponse,
    SelectedComponentsState,
    SyncResponse,
    UiPositionState,
    WorkflowStage,
    WorkspaceSnapshotPayload,
    WorkspaceSnapshotResponse,
} from '../api/types'
import { canEditWorkspace, useWorkspaceStore } from './workspaceStore'
import {
    isWorkspaceDeleted,
    onWorkspaceCatalogSynced,
    onWorkspaceDeleted,
} from './workspaceLifecycle'
import { useSyncQueueStore } from './syncQueueStore'
import { useAuthStore } from './authStore'

export const VALID_PERIODS = ['3', '6', '12'] as const
export type AnalyticsPeriod = (typeof VALID_PERIODS)[number]

export function normalizePeriod(period: unknown): AnalyticsPeriod {
    if (period === '3' || period === '6' || period === '12') {
        return period
    }
    return '6'
}

export function normalizeScrollY(scrollY: unknown): number {
    if (typeof scrollY === 'number' && Number.isFinite(scrollY) && scrollY >= 0) {
        return Math.round(scrollY)
    }
    return 0
}

export const VALID_WORKFLOW_STAGES = ['analysis', 'review', 'ready'] as const

export function normalizeWorkflowStage(
    stage: unknown
): WorkflowStage | undefined {
    if (stage === 'analysis' || stage === 'review' || stage === 'ready') {
        return stage
    }
    return undefined
}

export function normalizeSelectedComponents(
    value: unknown
): SelectedComponentsState | undefined {
    if (!value || typeof value !== 'object') return undefined
    const raw = value as Record<string, unknown>
    const next: SelectedComponentsState = {}

    if (raw.chartMetric === 'revenue' || raw.chartMetric === 'orders') {
        next.chartMetric = raw.chartMetric
    }
    if (typeof raw.selectedRegion === 'string') {
        next.selectedRegion = raw.selectedRegion
    } else if (raw.selectedRegion === null) {
        next.selectedRegion = null
    }
    if (typeof raw.activeSection === 'string') {
        next.activeSection = raw.activeSection
    } else if (raw.activeSection === null) {
        next.activeSection = null
    }

    return Object.keys(next).length > 0 ? next : undefined
}

export function normalizeCalculations(
    value: unknown
): CalculationState | undefined {
    if (!value || typeof value !== 'object') return undefined
    const raw = value as Record<string, unknown>
    const next: CalculationState = {}

    if (
        typeof raw.growthAdjustmentPct === 'number' &&
        Number.isFinite(raw.growthAdjustmentPct)
    ) {
        next.growthAdjustmentPct = raw.growthAdjustmentPct
    }
    if (
        typeof raw.targetMarginPct === 'number' &&
        Number.isFinite(raw.targetMarginPct)
    ) {
        next.targetMarginPct = raw.targetMarginPct
    }
    if (
        typeof raw.projectedRevenue === 'number' &&
        Number.isFinite(raw.projectedRevenue)
    ) {
        next.projectedRevenue = raw.projectedRevenue
    }
    if (
        typeof raw.estimatedMargin === 'number' &&
        Number.isFinite(raw.estimatedMargin)
    ) {
        next.estimatedMargin = raw.estimatedMargin
    }

    return Object.keys(next).length > 0 ? next : undefined
}

export function normalizeUiPosition(
    value: unknown
): UiPositionState | undefined {
    if (!value || typeof value !== 'object') return undefined
    const raw = value as Record<string, unknown>
    const next: UiPositionState = {}

    if (
        typeof raw.scrollY === 'number' &&
        Number.isFinite(raw.scrollY) &&
        raw.scrollY >= 0
    ) {
        next.scrollY = Math.round(raw.scrollY)
    }
    if (
        typeof raw.notesSelectionStart === 'number' &&
        Number.isFinite(raw.notesSelectionStart) &&
        raw.notesSelectionStart >= 0
    ) {
        next.notesSelectionStart = Math.round(raw.notesSelectionStart)
    }
    if (
        typeof raw.notesSelectionEnd === 'number' &&
        Number.isFinite(raw.notesSelectionEnd) &&
        raw.notesSelectionEnd >= 0
    ) {
        next.notesSelectionEnd = Math.round(raw.notesSelectionEnd)
    }

    return Object.keys(next).length > 0 ? next : undefined
}

export function normalizePendingAction(
    value: unknown
): PendingActionMetadata | undefined {
    if (!value || typeof value !== 'object') return undefined
    const raw = value as Record<string, unknown>
    if (typeof raw.type !== 'string' || !raw.type.trim()) {
        return undefined
    }
    const next: PendingActionMetadata = {
        type: raw.type.trim(),
    }
    if (typeof raw.targetId === 'string') {
        next.targetId = raw.targetId
    } else if (raw.targetId === null) {
        next.targetId = null
    }
    if (typeof raw.label === 'string') {
        next.label = raw.label
    }
    if (typeof raw.updatedAt === 'string') {
        next.updatedAt = raw.updatedAt
    }
    return next
}

export interface OperationalStateSource {
    period?: unknown
    notes?: unknown
    scrollY?: unknown
    schemaVersion?: unknown
    workflowStage?: unknown
    selectedComponents?: unknown
    calculations?: unknown
    uiPosition?: unknown
    pendingAction?: unknown
}

export function hasExtendedOperationalState(
    source: OperationalStateSource | null | undefined
): boolean {
    if (!source) return false
    return Boolean(
        normalizeWorkflowStage(source.workflowStage) ||
            normalizeSelectedComponents(source.selectedComponents) ||
            normalizeCalculations(source.calculations) ||
            normalizeUiPosition(source.uiPosition) ||
            normalizePendingAction(source.pendingAction)
    )
}

export function isOperationalV2Source(
    source: OperationalStateSource | null | undefined
): boolean {
    if (!source) return false
    return (
        hasExtendedOperationalState(source) ||
        (typeof source.schemaVersion === 'number' &&
            Number.isFinite(source.schemaVersion) &&
            source.schemaVersion >= 2)
    )
}

export function resolvePayloadSchemaVersion(
    source: OperationalStateSource | null | undefined,
    fallbackSchemaVersion = 1
): number {
    if (hasExtendedOperationalState(source)) {
        return typeof source?.schemaVersion === 'number' &&
            source.schemaVersion >= 2
            ? source.schemaVersion
            : 2
    }
    if (
        typeof source?.schemaVersion === 'number' &&
        Number.isFinite(source.schemaVersion) &&
        source.schemaVersion >= 1
    ) {
        return source.schemaVersion
    }
    return fallbackSchemaVersion >= 1 ? fallbackSchemaVersion : 1
}

export function buildSnapshotPayload(
    source: OperationalStateSource | null | undefined
): WorkspaceSnapshotPayload {
    const uiPosition = normalizeUiPosition(source?.uiPosition)
    const scrollY = normalizeScrollY(source?.scrollY ?? uiPosition?.scrollY)
    const payload: WorkspaceSnapshotPayload = {
        period: normalizePeriod(source?.period),
        notes: typeof source?.notes === 'string' ? source.notes : '',
        scrollY,
    }

    const workflowStage = normalizeWorkflowStage(source?.workflowStage)
    if (workflowStage) {
        payload.workflowStage = workflowStage
    }

    const selectedComponents = normalizeSelectedComponents(
        source?.selectedComponents
    )
    if (selectedComponents) {
        payload.selectedComponents = selectedComponents
    }

    const calculations = normalizeCalculations(source?.calculations)
    if (calculations) {
        payload.calculations = calculations
    }

    if (uiPosition) {
        payload.uiPosition = {
            ...uiPosition,
            scrollY,
        }
    }

    const pendingAction = normalizePendingAction(source?.pendingAction)
    if (pendingAction) {
        payload.pendingAction = pendingAction
    }

    return payload
}

function stableOperationalSerialize(value: unknown): string {
    return JSON.stringify(value ?? null)
}

function buildSessionFromOperational(
    source: OperationalStateSource | null | undefined,
    meta: {
        lastSaved: string | null
        baseServerVersion: number
        localRevision: number
        dirty: boolean
    }
): WorkspaceSession {
    const payload = buildSnapshotPayload(source)
    const schemaVersion = resolvePayloadSchemaVersion(source, 1)
    const session: WorkspaceSession = {
        period: normalizePeriod(payload.period),
        notes: typeof payload.notes === 'string' ? payload.notes : '',
        scrollY: normalizeScrollY(payload.scrollY),
        lastSaved: meta.lastSaved,
        baseServerVersion: meta.baseServerVersion,
        localRevision: meta.localRevision,
        dirty: meta.dirty,
    }
    if (schemaVersion > 1) {
        session.schemaVersion = schemaVersion
    }
    if (payload.workflowStage) {
        session.workflowStage = payload.workflowStage
    }
    if (payload.selectedComponents) {
        session.selectedComponents = payload.selectedComponents
    }
    if (payload.calculations) {
        session.calculations = payload.calculations
    }
    if (payload.uiPosition) {
        session.uiPosition = payload.uiPosition
    }
    if (payload.pendingAction) {
        session.pendingAction = payload.pendingAction
    }
    return session
}

export type SnapshotReason = 'manual' | 'pre-restore'
export type SnapshotSyncStatus = 'synced' | 'local-only' | 'pending'

export interface WorkspaceSnapshot {
    id: string
    workspaceId: string
    period: string
    notes: string
    scrollY: number
    createdAt: string
    reason?: SnapshotReason
    serverVersion?: number
    schemaVersion?: number
    workflowStage?: WorkflowStage
    selectedComponents?: SelectedComponentsState
    calculations?: CalculationState
    uiPosition?: UiPositionState
    pendingAction?: PendingActionMetadata | null
    createdByUserId?: string
    deviceSessionId?: string | null
    syncStatus?: SnapshotSyncStatus
}

export interface WorkspaceSession {
    period: string
    notes: string
    scrollY: number
    lastSaved: string | null
    baseServerVersion?: number
    localRevision?: number
    dirty?: boolean
    schemaVersion?: number
    workflowStage?: WorkflowStage
    selectedComponents?: SelectedComponentsState
    calculations?: CalculationState
    uiPosition?: UiPositionState
    pendingAction?: PendingActionMetadata | null
}

export interface ConflictMergeDraft {
    workspaceId: string
    notes: string
    workflowStage?: WorkflowStage
    selectedComponents?: SelectedComponentsState
    calculations?: CalculationState
    uiPosition?: UiPositionState
    updatedAt: string
}

export interface UpdateSessionOptions {
    markDirty?: boolean
    baseServerVersion?: number
}

export interface RestoreSnapshotResult {
    ok: boolean
    snapshot?: WorkspaceSnapshot
    backupSnapshot?: WorkspaceSnapshot
    error?: string
}

export interface RemoteSnapshotSaveResult {
    ok: boolean
    snapshot: WorkspaceSnapshot | null
    synced: boolean
    error?: string
}

export interface WorkspacePaginationMeta {
    page: number
    size: number
    totalElements: number
    totalPages: number
}

export type SnapshotLookupSource = 'server' | 'cache'

export interface SnapshotVersionLookupResult {
    snapshot: WorkspaceSnapshot
    source: SnapshotLookupSource
}

const headSnapshotFetchSeq = new Map<string, number>()
const snapshotPaginationFetchSeq = new Map<string, number>()
const recoveryEventFetchSeq = new Map<string, number>()

function sortWorkspaceSnapshots(
    snapshots: WorkspaceSnapshot[]
): WorkspaceSnapshot[] {
    return [...snapshots].sort((a, b) => {
        const versionDiff = (b.serverVersion ?? 0) - (a.serverVersion ?? 0)
        if (versionDiff !== 0) return versionDiff
        return Date.parse(b.createdAt) - Date.parse(a.createdAt)
    })
}

function upsertWorkspaceSnapshotList(
    allSnapshots: WorkspaceSnapshot[],
    workspaceId: string,
    incoming: WorkspaceSnapshot,
    replaceId?: string
): WorkspaceSnapshot[] {
    const otherWorkspaces = allSnapshots.filter(
        (s) => s.workspaceId !== workspaceId
    )
    const currentWorkspaceList = allSnapshots.filter(
        (s) => s.workspaceId === workspaceId
    )
    const byId = new Map<string, WorkspaceSnapshot>()
    for (const snap of currentWorkspaceList) {
        if (replaceId && snap.id === replaceId) {
            continue
        }
        byId.set(snap.id, snap)
    }
    byId.set(incoming.id, incoming)
    return [
        ...sortWorkspaceSnapshots(Array.from(byId.values())),
        ...otherWorkspaces,
    ]
}

export function mapSnapshotResponse(
    res: WorkspaceSnapshotResponse
): WorkspaceSnapshot {
    const payload = res.snapshotJson ?? {}
    const workflowStage = normalizeWorkflowStage(payload.workflowStage)
    const selectedComponents = normalizeSelectedComponents(
        payload.selectedComponents
    )
    const calculations = normalizeCalculations(payload.calculations)
    const uiPosition = normalizeUiPosition(payload.uiPosition)
    const pendingAction = normalizePendingAction(payload.pendingAction)
    const mapped: WorkspaceSnapshot = {
        id: res.id,
        workspaceId: res.workspaceId,
        period: normalizePeriod(payload.period),
        notes: typeof payload.notes === 'string' ? payload.notes : '',
        scrollY: normalizeScrollY(payload.scrollY ?? uiPosition?.scrollY),
        createdAt: res.createdAt,
        reason: res.reason === 'pre-restore' ? 'pre-restore' : 'manual',
        serverVersion: res.serverVersion,
        schemaVersion: res.schemaVersion,
        createdByUserId: res.createdByUserId,
        deviceSessionId: res.deviceSessionId,
        syncStatus: 'synced',
    }
    if (workflowStage) mapped.workflowStage = workflowStage
    if (selectedComponents) mapped.selectedComponents = selectedComponents
    if (calculations) mapped.calculations = calculations
    if (uiPosition) mapped.uiPosition = uiPosition
    if (pendingAction) mapped.pendingAction = pendingAction
    return mapped
}

export const STATE_ENGINE_STORAGE_KEY = 'flowback-state-engine'

const DEFAULT_SESSION: WorkspaceSession = {
    period: '6',
    notes: '',
    scrollY: 0,
    lastSaved: null,
}

function getWorkspaceForState(workspaceId: string) {
    return useWorkspaceStore
        .getState()
        .workspaces.find((w) => w.id === workspaceId)
}

function canModifyWorkspaceState(workspaceId: string): boolean {
    const workspace = getWorkspaceForState(workspaceId)
    return canEditWorkspace(workspace?.role)
}

interface WorkspaceState {
    sessions: Record<string, WorkspaceSession | undefined>
    snapshots: WorkspaceSnapshot[]
    snapshotPaginationByWorkspace: Record<
        string,
        WorkspacePaginationMeta | undefined
    >
    recoveryEventsByWorkspace: Record<
        string,
        RecoveryEventResponse[] | undefined
    >
    recoveryEventPaginationByWorkspace: Record<
        string,
        WorkspacePaginationMeta | undefined
    >
    pendingEditorWorkspaces: Record<string, boolean | undefined>
    mergeDrafts: Record<string, ConflictMergeDraft | undefined>
    recoveryCount: number
    isLoadingSnapshots: boolean
    snapshotSyncError: string | null
    isLoadingRecoveryEvents: boolean
    recoveryEventsError: string | null

    ensureSession: (workspaceId: string) => void
    setEditorPending: (workspaceId: string, pending: boolean) => void
    updateSession: (
        workspaceId: string,
        changes: Partial<WorkspaceSession>,
        options?: UpdateSessionOptions
    ) => void

    createSnapshot: (
        workspaceId: string,
        reason?: SnapshotReason
    ) => WorkspaceSnapshot | null
    restoreSnapshot: (snapshotId: string) => RestoreSnapshotResult

    fetchSnapshotsRemote: (
        workspaceId: string,
        page?: number,
        size?: number
    ) => Promise<void>
    fetchRecoveryEventsRemote: (
        workspaceId: string,
        page?: number,
        size?: number
    ) => Promise<void>
    createSnapshotRemote: (
        workspaceId: string,
        reason?: SnapshotReason
    ) => Promise<RemoteSnapshotSaveResult>
    retryPendingSnapshotSync: (
        workspaceId: string,
        snapshotId: string
    ) => Promise<RemoteSnapshotSaveResult>
    fetchSnapshotByIdRemote: (
        workspaceId: string,
        snapshotId: string
    ) => Promise<WorkspaceSnapshot>
    fetchSnapshotByVersionRemote: (
        workspaceId: string,
        version: number
    ) => Promise<WorkspaceSnapshot>
    lookupSnapshotByVersion: (
        workspaceId: string,
        version: number
    ) => Promise<SnapshotVersionLookupResult>
    restoreSnapshotRemote: (
        workspaceId: string,
        snapshotId: string,
        options?: {
            syncPreRestoreBackup?: boolean
            onLocalRestored?: (result: RestoreSnapshotResult) => void
        }
    ) => Promise<RestoreSnapshotResult>
    applySyncSuccess: (workspaceId: string, response: SyncResponse) => void
    applySnapshotSynced: (
        workspaceId: string,
        tempOrServerId: string,
        response: WorkspaceSnapshotResponse
    ) => WorkspaceSnapshot
    applyResolvedConflictState: (
        workspaceId: string,
        payload: WorkspaceSnapshotPayload,
        serverVersion: number,
        resolvedSnapshot?: WorkspaceSnapshotResponse | null,
        resolvedConflictId?: string
    ) => void
    setMergeDraft: (
        conflictId: string,
        draft: Omit<ConflictMergeDraft, 'updatedAt'>
    ) => void
    clearMergeDraft: (conflictId: string) => void
    clearWorkspaceMergeDrafts: (workspaceId: string) => void
    removeWorkspaceState: (workspaceId: string) => void
    pruneOrphanedState: (validWorkspaceIds: Set<string>) => void
    resetForAccountTransition: () => void
}

export const useWorkspaceStateStore = create<WorkspaceState>()(
    persist(
        (set, get) => ({
            sessions: {},
            snapshots: [],
            snapshotPaginationByWorkspace: {},
            recoveryEventsByWorkspace: {},
            recoveryEventPaginationByWorkspace: {},
            pendingEditorWorkspaces: {},
            mergeDrafts: {},
            recoveryCount: 0,
            isLoadingSnapshots: false,
            snapshotSyncError: null,
            isLoadingRecoveryEvents: false,
            recoveryEventsError: null,

            setEditorPending: (workspaceId, pending) => {
                if (!workspaceId) return
                set((state) => {
                    const current = Boolean(
                        state.pendingEditorWorkspaces[workspaceId]
                    )
                    if (current === pending) return state
                    const next = { ...state.pendingEditorWorkspaces }
                    if (pending) {
                        next[workspaceId] = true
                    } else {
                        delete next[workspaceId]
                    }
                    return { pendingEditorWorkspaces: next }
                })
            },

            ensureSession: (workspaceId) => {
                if (!workspaceId) return
                if (get().sessions[workspaceId]) return

                const workspace = useWorkspaceStore
                    .getState()
                    .workspaces.find((w) => w.id === workspaceId)
                const baseServerVersion =
                    workspace?.currentServerVersion ?? 0

                set((state) => ({
                    sessions: {
                        ...state.sessions,
                        [workspaceId]: {
                            ...DEFAULT_SESSION,
                            baseServerVersion,
                            localRevision: 0,
                            dirty: false,
                        },
                    },
                }))
            },

            updateSession: (workspaceId, changes, options) => {
                if (!workspaceId) return

                const workspace = getWorkspaceForState(workspaceId)
                if (!canEditWorkspace(workspace?.role)) {
                    return
                }
                const shouldMarkDirty = options?.markDirty ?? true

                let syncedPayload: WorkspaceSnapshotPayload | null = null
                let nextBaseVersion = 0
                let nextLocalRevision = 0
                let nextSchemaVersion = workspace?.schemaVersion ?? 1

                set((state) => {
                    const existing = state.sessions[workspaceId] ?? DEFAULT_SESSION
                    const nextPeriod =
                        changes.period !== undefined
                            ? normalizePeriod(changes.period)
                            : normalizePeriod(existing.period)
                    const nextUiPosition =
                        changes.uiPosition !== undefined
                            ? normalizeUiPosition(changes.uiPosition)
                            : normalizeUiPosition(existing.uiPosition)
                    const nextScrollY =
                        changes.scrollY !== undefined
                            ? normalizeScrollY(changes.scrollY)
                            : changes.uiPosition !== undefined &&
                                nextUiPosition?.scrollY !== undefined
                              ? nextUiPosition.scrollY
                              : normalizeScrollY(existing.scrollY)
                    const nextNotes =
                        changes.notes !== undefined ? changes.notes : existing.notes
                    const nextWorkflowStage =
                        changes.workflowStage !== undefined
                            ? normalizeWorkflowStage(changes.workflowStage)
                            : normalizeWorkflowStage(existing.workflowStage)
                    const nextSelectedComponents =
                        changes.selectedComponents !== undefined
                            ? normalizeSelectedComponents(
                                  changes.selectedComponents
                              )
                            : normalizeSelectedComponents(
                                  existing.selectedComponents
                              )
                    const nextCalculations =
                        changes.calculations !== undefined
                            ? normalizeCalculations(changes.calculations)
                            : normalizeCalculations(existing.calculations)
                    const nextPendingAction =
                        changes.pendingAction !== undefined
                            ? normalizePendingAction(changes.pendingAction)
                            : normalizePendingAction(existing.pendingAction)

                    nextBaseVersion =
                        options?.baseServerVersion ??
                        existing.baseServerVersion ??
                        workspace?.currentServerVersion ??
                        0
                    nextLocalRevision = shouldMarkDirty
                        ? (existing.localRevision ?? 0) + 1
                        : (existing.localRevision ?? 0)

                    const nextSession: WorkspaceSession = {
                        period: nextPeriod,
                        notes: nextNotes,
                        scrollY: nextScrollY,
                        lastSaved: new Date().toISOString(),
                        baseServerVersion: nextBaseVersion,
                        localRevision: nextLocalRevision,
                        dirty: shouldMarkDirty
                            ? true
                            : Boolean(existing.dirty),
                    }
                    if (nextWorkflowStage) {
                        nextSession.workflowStage = nextWorkflowStage
                    }
                    if (nextSelectedComponents) {
                        nextSession.selectedComponents = nextSelectedComponents
                    }
                    if (nextCalculations) {
                        nextSession.calculations = nextCalculations
                    }
                    if (nextUiPosition) {
                        nextSession.uiPosition = {
                            ...nextUiPosition,
                            scrollY: nextScrollY,
                        }
                    }
                    if (nextPendingAction) {
                        nextSession.pendingAction = nextPendingAction
                    }

                    nextSchemaVersion = resolvePayloadSchemaVersion(
                        {
                            ...nextSession,
                            schemaVersion:
                                changes.schemaVersion ?? existing.schemaVersion,
                        },
                        workspace?.schemaVersion ?? 1
                    )
                    if (nextSchemaVersion > 1) {
                        nextSession.schemaVersion = nextSchemaVersion
                    } else if (existing.schemaVersion !== undefined) {
                        nextSession.schemaVersion = existing.schemaVersion
                    }

                    syncedPayload = buildSnapshotPayload(nextSession)

                    return {
                        sessions: {
                            ...state.sessions,
                            [workspaceId]: nextSession,
                        },
                    }
                })

                if (
                    shouldMarkDirty &&
                    syncedPayload &&
                    useAuthStore.getState().isAuthenticated &&
                    !workspace?.isDemo
                ) {
                    useSyncQueueStore.getState().enqueueStateSync(workspaceId, {
                        baseServerVersion: nextBaseVersion,
                        localRevision: nextLocalRevision,
                        schemaVersion: nextSchemaVersion,
                        payload: syncedPayload,
                    })
                }
            },

            createSnapshot: (workspaceId, reason = 'manual') => {
                if (!workspaceId) return null
                if (!canModifyWorkspaceState(workspaceId)) {
                    return null
                }

                const session = get().sessions[workspaceId] ?? DEFAULT_SESSION
                const snapshotPayload = buildSnapshotPayload(session)
                const schemaVersion = resolvePayloadSchemaVersion(session, 1)

                const snapshot: WorkspaceSnapshot = {
                    id: crypto.randomUUID(),
                    workspaceId,
                    period: normalizePeriod(snapshotPayload.period),
                    notes:
                        typeof snapshotPayload.notes === 'string'
                            ? snapshotPayload.notes
                            : '',
                    scrollY: normalizeScrollY(snapshotPayload.scrollY),
                    createdAt: new Date().toISOString(),
                    reason,
                }
                if (schemaVersion > 1) {
                    snapshot.schemaVersion = schemaVersion
                }
                if (snapshotPayload.workflowStage) {
                    snapshot.workflowStage = snapshotPayload.workflowStage
                }
                if (snapshotPayload.selectedComponents) {
                    snapshot.selectedComponents =
                        snapshotPayload.selectedComponents
                }
                if (snapshotPayload.calculations) {
                    snapshot.calculations = snapshotPayload.calculations
                }
                if (snapshotPayload.uiPosition) {
                    snapshot.uiPosition = snapshotPayload.uiPosition
                }
                if (snapshotPayload.pendingAction) {
                    snapshot.pendingAction = snapshotPayload.pendingAction
                }

                set((state) => ({
                    snapshots: [snapshot, ...state.snapshots],
                }))

                return snapshot
            },

            restoreSnapshot: (snapshotId) => {
                if (!snapshotId) {
                    return { ok: false, error: 'Snapshot identifier is missing.' }
                }

                const target = get().snapshots.find(
                    (item) => item.id === snapshotId
                )

                if (!target) {
                    return {
                        ok: false,
                        error: 'The selected snapshot could not be found.',
                    }
                }

                if (!target.workspaceId || typeof target.notes !== 'string') {
                    return {
                        ok: false,
                        error: 'The selected snapshot contains invalid session data.',
                    }
                }

                const workspace = getWorkspaceForState(target.workspaceId)
                if (!canEditWorkspace(workspace?.role)) {
                    return {
                        ok: false,
                        error: 'Viewers cannot restore snapshots in this workspace.',
                    }
                }

                const isAuthenticated = useAuthStore.getState().isAuthenticated
                const isServerBacked =
                    isAuthenticated &&
                    !workspace?.isDemo &&
                    canEditWorkspace(workspace?.role)

                const existingSession = get().sessions[target.workspaceId]
                let backupSnapshot: WorkspaceSnapshot | undefined

                if (existingSession) {
                    const backupPayload = buildSnapshotPayload(existingSession)
                    const backupSchemaVersion = resolvePayloadSchemaVersion(
                        existingSession,
                        1
                    )
                    backupSnapshot = {
                        id: crypto.randomUUID(),
                        workspaceId: target.workspaceId,
                        period: normalizePeriod(backupPayload.period),
                        notes:
                            typeof backupPayload.notes === 'string'
                                ? backupPayload.notes
                                : '',
                        scrollY: normalizeScrollY(backupPayload.scrollY),
                        createdAt: new Date().toISOString(),
                        reason: 'pre-restore',
                        syncStatus: isServerBacked ? 'pending' : undefined,
                    }
                    if (backupSchemaVersion > 1) {
                        backupSnapshot.schemaVersion = backupSchemaVersion
                    }
                    if (backupPayload.workflowStage) {
                        backupSnapshot.workflowStage =
                            backupPayload.workflowStage
                    }
                    if (backupPayload.selectedComponents) {
                        backupSnapshot.selectedComponents =
                            backupPayload.selectedComponents
                    }
                    if (backupPayload.calculations) {
                        backupSnapshot.calculations = backupPayload.calculations
                    }
                    if (backupPayload.uiPosition) {
                        backupSnapshot.uiPosition = backupPayload.uiPosition
                    }
                    if (backupPayload.pendingAction) {
                        backupSnapshot.pendingAction =
                            backupPayload.pendingAction
                    }
                }

                const restoredPayload = buildSnapshotPayload(target)
                const restoredPeriod = normalizePeriod(restoredPayload.period)
                const restoredScrollY = normalizeScrollY(
                    restoredPayload.scrollY
                )
                const restoredNotes =
                    typeof restoredPayload.notes === 'string'
                        ? restoredPayload.notes
                        : ''
                const restoredSchemaVersion = resolvePayloadSchemaVersion(
                    target,
                    workspace?.schemaVersion ?? 1
                )

                const currentPeriod = normalizePeriod(
                    existingSession?.period ?? DEFAULT_SESSION.period
                )
                const currentNotes =
                    typeof existingSession?.notes === 'string'
                        ? existingSession.notes
                        : DEFAULT_SESSION.notes
                const currentScrollY = normalizeScrollY(
                    existingSession?.scrollY ?? DEFAULT_SESSION.scrollY
                )

                const differsFromCurrent =
                    existingSession === undefined ||
                    currentPeriod !== restoredPeriod ||
                    currentNotes !== restoredNotes ||
                    currentScrollY !== restoredScrollY ||
                    normalizeWorkflowStage(existingSession.workflowStage) !==
                        restoredPayload.workflowStage ||
                    stableOperationalSerialize(
                        normalizeSelectedComponents(
                            existingSession.selectedComponents
                        )
                    ) !==
                        stableOperationalSerialize(
                            restoredPayload.selectedComponents
                        ) ||
                    stableOperationalSerialize(
                        normalizeCalculations(existingSession.calculations)
                    ) !==
                        stableOperationalSerialize(
                            restoredPayload.calculations
                        ) ||
                    stableOperationalSerialize(
                        normalizeUiPosition(existingSession.uiPosition)
                    ) !==
                        stableOperationalSerialize(
                            restoredPayload.uiPosition
                        ) ||
                    stableOperationalSerialize(
                        normalizePendingAction(existingSession.pendingAction)
                    ) !==
                        stableOperationalSerialize(
                            restoredPayload.pendingAction
                        )

                const nextDirty = Boolean(existingSession?.dirty) || differsFromCurrent
                const preservedBaseServerVersion =
                    existingSession?.baseServerVersion ??
                    workspace?.currentServerVersion ??
                    0
                const nextLocalRevision = nextDirty
                    ? (existingSession?.localRevision ?? 0) + 1
                    : (existingSession?.localRevision ?? 0)

                const restoredSession: WorkspaceSession = {
                    period: restoredPeriod,
                    notes: restoredNotes,
                    scrollY: restoredScrollY,
                    lastSaved: new Date().toISOString(),
                    baseServerVersion: preservedBaseServerVersion,
                    localRevision: nextLocalRevision,
                    dirty: nextDirty,
                }
                if (restoredSchemaVersion > 1) {
                    restoredSession.schemaVersion = restoredSchemaVersion
                }
                if (restoredPayload.workflowStage) {
                    restoredSession.workflowStage =
                        restoredPayload.workflowStage
                }
                if (restoredPayload.selectedComponents) {
                    restoredSession.selectedComponents =
                        restoredPayload.selectedComponents
                }
                if (restoredPayload.calculations) {
                    restoredSession.calculations = restoredPayload.calculations
                }
                if (restoredPayload.uiPosition) {
                    restoredSession.uiPosition = restoredPayload.uiPosition
                }
                if (restoredPayload.pendingAction) {
                    restoredSession.pendingAction =
                        restoredPayload.pendingAction
                }

                set((state) => ({
                    sessions: {
                        ...state.sessions,
                        [target.workspaceId]: restoredSession,
                    },
                    snapshots: backupSnapshot
                        ? [backupSnapshot, ...state.snapshots]
                        : state.snapshots,
                    recoveryCount: state.recoveryCount + 1,
                }))

                if (nextDirty && isServerBacked) {
                    useSyncQueueStore
                        .getState()
                        .enqueueStateSync(target.workspaceId, {
                            baseServerVersion: preservedBaseServerVersion,
                            localRevision: nextLocalRevision,
                            schemaVersion: restoredSchemaVersion,
                            payload: restoredPayload,
                        })
                }

                return {
                    ok: true,
                    snapshot: {
                        ...target,
                        period: restoredPeriod,
                        scrollY: restoredScrollY,
                    },
                    backupSnapshot,
                }
            },

            fetchSnapshotsRemote: async (workspaceId, page = 0, size = 20) => {
                if (!workspaceId || isWorkspaceDeleted(workspaceId)) return
                const startedAuthEpoch = useAuthStore.getState().authEpoch
                const isHeadPage = page === 0
                const requestSeq = isHeadPage
                    ? (headSnapshotFetchSeq.get(workspaceId) ?? 0) + 1
                    : (snapshotPaginationFetchSeq.get(workspaceId) ?? 0) + 1

                if (isHeadPage) {
                    headSnapshotFetchSeq.set(workspaceId, requestSeq)
                } else {
                    snapshotPaginationFetchSeq.set(workspaceId, requestSeq)
                }
                const startedHeadSeq =
                    headSnapshotFetchSeq.get(workspaceId) ?? 0

                set({ isLoadingSnapshots: true, snapshotSyncError: null })

                try {
                    const response = await snapshotsApi.list(
                        workspaceId,
                        page,
                        size
                    )
                    if (
                        useAuthStore.getState().authEpoch !== startedAuthEpoch ||
                        isWorkspaceDeleted(workspaceId)
                    ) {
                        return
                    }
                    if (isHeadPage) {
                        if (headSnapshotFetchSeq.get(workspaceId) !== requestSeq) {
                            return
                        }
                    } else if (
                        snapshotPaginationFetchSeq.get(workspaceId) !==
                            requestSeq ||
                        (headSnapshotFetchSeq.get(workspaceId) ?? 0) !==
                            startedHeadSeq
                    ) {
                        return
                    }

                    const remoteMapped = (response.content ?? []).map(
                        mapSnapshotResponse
                    )
                    const remoteById = new Map(
                        remoteMapped.map((s) => [s.id, s])
                    )
                    const maxRemoteVersion = remoteMapped.reduce(
                        (max, item) => Math.max(max, item.serverVersion ?? 0),
                        0
                    )

                    const queueState = useSyncQueueStore.getState()
                    const hasQueuedSyncState = queueState.items.some(
                        (item) =>
                            item.workspaceId === workspaceId &&
                            item.type === 'SYNC_STATE'
                    )
                    const hasOpenConflicts =
                        (queueState.conflictsByWorkspace[workspaceId]?.length ??
                            0) > 0

                    set((state) => {
                        const otherWorkspaceSnapshots = state.snapshots.filter(
                            (s) => s.workspaceId !== workspaceId
                        )
                        const existingWorkspaceSnapshots =
                            state.snapshots.filter(
                                (s) => s.workspaceId === workspaceId
                            )

                        const mergedById = new Map<string, WorkspaceSnapshot>()

                        for (const existingSnap of existingWorkspaceSnapshots) {
                            if (existingSnap.syncStatus !== 'synced') {
                                if (!remoteById.has(existingSnap.id)) {
                                    mergedById.set(existingSnap.id, existingSnap)
                                }
                            } else if (!isHeadPage) {
                                // Pagination (page > 0): preserve all previously fetched snapshots
                                mergedById.set(existingSnap.id, existingSnap)
                            } else if (
                                (existingSnap.serverVersion ?? 0) >
                                maxRemoteVersion
                            ) {
                                // Stale page-0 protection: preserve newer synced snapshots already created locally
                                mergedById.set(existingSnap.id, existingSnap)
                            }
                        }

                        for (const remoteSnap of remoteMapped) {
                            mergedById.set(remoteSnap.id, remoteSnap)
                        }

                        const mergedForWorkspace = sortWorkspaceSnapshots(
                            Array.from(mergedById.values())
                        )

                        const existingSession = state.sessions[workspaceId]
                        const latestRemote = isHeadPage
                            ? remoteMapped[0]
                            : undefined
                        const latestVersion = latestRemote?.serverVersion ?? 0
                        const existingBaseVersion =
                            existingSession?.baseServerVersion ?? 0

                        const isEditorPending = Boolean(
                            state.pendingEditorWorkspaces[workspaceId]
                        )
                        const sessionIsClean =
                            !existingSession ||
                            (!existingSession.dirty &&
                                !hasQueuedSyncState &&
                                !hasOpenConflicts &&
                                !isEditorPending)

                        const existingHasV2 =
                            isOperationalV2Source(existingSession)
                        const latestHasV2 = isOperationalV2Source(latestRemote)
                        const isStaleV1Downgrade =
                            Boolean(existingSession && latestRemote) &&
                            existingHasV2 &&
                            !latestHasV2

                        const shouldRefreshCleanSession =
                            Boolean(latestRemote) &&
                            sessionIsClean &&
                            !isStaleV1Downgrade &&
                            (!existingSession ||
                                (existingSession.lastSaved === null
                                    ? latestVersion >= existingBaseVersion
                                    : latestVersion > existingBaseVersion))

                        if (isHeadPage && latestRemote) {
                            const currentWs = useWorkspaceStore
                                .getState()
                                .workspaces.find((w) => w.id === workspaceId)
                            if (
                                currentWs &&
                                currentWs.syncStatus !== 'pending' &&
                                latestRemote.serverVersion !== undefined &&
                                latestRemote.serverVersion >
                                    (currentWs.currentServerVersion ?? 0)
                            ) {
                                useWorkspaceStore
                                    .getState()
                                    .setWorkspaceServerVersion(
                                        workspaceId,
                                        latestRemote.serverVersion,
                                        latestRemote.createdAt
                                    )
                            }
                        }

                        return {
                            snapshots: [
                                ...mergedForWorkspace,
                                ...otherWorkspaceSnapshots,
                            ],
                            snapshotPaginationByWorkspace: {
                                ...state.snapshotPaginationByWorkspace,
                                [workspaceId]: {
                                    page: response.page,
                                    size: response.size,
                                    totalElements: response.totalElements,
                                    totalPages: response.totalPages,
                                },
                            },
                            sessions:
                                shouldRefreshCleanSession && latestRemote
                                    ? {
                                          ...state.sessions,
                                          [workspaceId]:
                                              buildSessionFromOperational(
                                                  latestRemote,
                                                  {
                                                      lastSaved:
                                                          latestRemote.createdAt,
                                                      baseServerVersion:
                                                          latestRemote.serverVersion ??
                                                          0,
                                                      localRevision:
                                                          existingSession?.localRevision ??
                                                          0,
                                                      dirty: false,
                                                  }
                                              ),
                                      }
                                    : state.sessions,
                            isLoadingSnapshots: false,
                            snapshotSyncError: null,
                        }
                    })
                } catch (err) {
                    if (
                        useAuthStore.getState().authEpoch !== startedAuthEpoch ||
                        isWorkspaceDeleted(workspaceId)
                    ) {
                        return
                    }
                    if (
                        isHeadPage
                            ? headSnapshotFetchSeq.get(workspaceId) !==
                              requestSeq
                            : snapshotPaginationFetchSeq.get(workspaceId) !==
                              requestSeq
                    ) {
                        return
                    }
                    const message =
                        err instanceof Error
                            ? err.message
                            : 'Unable to load snapshots from server.'
                    set({
                        isLoadingSnapshots: false,
                        snapshotSyncError: message,
                    })
                }
            },

            fetchRecoveryEventsRemote: async (
                workspaceId,
                page = 0,
                size = 10
            ) => {
                if (!workspaceId || isWorkspaceDeleted(workspaceId)) return
                const startedAuthEpoch = useAuthStore.getState().authEpoch
                const requestSeq =
                    (recoveryEventFetchSeq.get(workspaceId) ?? 0) + 1
                recoveryEventFetchSeq.set(workspaceId, requestSeq)

                set({
                    isLoadingRecoveryEvents: true,
                    recoveryEventsError: null,
                })

                try {
                    const response = await recoveryEventsApi.list(
                        workspaceId,
                        page,
                        size
                    )
                    if (
                        useAuthStore.getState().authEpoch !== startedAuthEpoch ||
                        isWorkspaceDeleted(workspaceId) ||
                        recoveryEventFetchSeq.get(workspaceId) !== requestSeq
                    ) {
                        return
                    }
                    if (!response || !Array.isArray(response.content)) {
                        throw new Error('Invalid recovery events response.')
                    }
                    const validEvents = response.content.filter(
                        (item): item is RecoveryEventResponse =>
                            Boolean(item) &&
                            typeof item.id === 'string' &&
                            typeof item.eventType === 'string'
                    )
                    if (
                        response.content.length > 0 &&
                        validEvents.length === 0
                    ) {
                        throw new Error('Invalid recovery events response.')
                    }

                    set((state) => {
                        const existing =
                            page > 0
                                ? (state.recoveryEventsByWorkspace[
                                      workspaceId
                                  ] ?? [])
                                : []
                        const byId = new Map<string, RecoveryEventResponse>()
                        for (const event of existing) {
                            byId.set(event.id, event)
                        }
                        for (const event of validEvents) {
                            byId.set(event.id, event)
                        }
                        const merged = Array.from(byId.values()).sort(
                            (a, b) =>
                                Date.parse(b.createdAt) -
                                Date.parse(a.createdAt)
                        )

                        return {
                            recoveryEventsByWorkspace: {
                                ...state.recoveryEventsByWorkspace,
                                [workspaceId]: merged,
                            },
                            recoveryEventPaginationByWorkspace: {
                                ...state.recoveryEventPaginationByWorkspace,
                                [workspaceId]: {
                                    page: response.page,
                                    size: response.size,
                                    totalElements: response.totalElements,
                                    totalPages: response.totalPages,
                                },
                            },
                            isLoadingRecoveryEvents: false,
                            recoveryEventsError: null,
                        }
                    })
                } catch (err) {
                    if (
                        useAuthStore.getState().authEpoch !== startedAuthEpoch ||
                        isWorkspaceDeleted(workspaceId) ||
                        recoveryEventFetchSeq.get(workspaceId) !== requestSeq
                    ) {
                        return
                    }
                    const message =
                        err instanceof Error
                            ? err.message
                            : 'Unable to load recovery events from server.'
                    set({
                        isLoadingRecoveryEvents: false,
                        recoveryEventsError: message,
                    })
                }
            },

            createSnapshotRemote: async (workspaceId, reason = 'manual') => {
                if (!workspaceId) {
                    return {
                        ok: false,
                        snapshot: null,
                        synced: false,
                        error: 'Workspace identifier is missing.',
                    }
                }

                if (!canModifyWorkspaceState(workspaceId)) {
                    return {
                        ok: false,
                        snapshot: null,
                        synced: false,
                        error: 'Viewers cannot create snapshots in this workspace.',
                    }
                }

                const startedAuthEpoch = useAuthStore.getState().authEpoch
                const session = get().sessions[workspaceId] ?? DEFAULT_SESSION
                const snapshotPayload = buildSnapshotPayload(session)
                const schemaVersion = resolvePayloadSchemaVersion(session, 1)
                const localSnapshot: WorkspaceSnapshot = {
                    id: crypto.randomUUID(),
                    workspaceId,
                    period: normalizePeriod(snapshotPayload.period),
                    notes:
                        typeof snapshotPayload.notes === 'string'
                            ? snapshotPayload.notes
                            : '',
                    scrollY: normalizeScrollY(snapshotPayload.scrollY),
                    createdAt: new Date().toISOString(),
                    reason,
                    syncStatus: 'pending',
                }
                if (schemaVersion > 1) {
                    localSnapshot.schemaVersion = schemaVersion
                }
                if (snapshotPayload.workflowStage) {
                    localSnapshot.workflowStage = snapshotPayload.workflowStage
                }
                if (snapshotPayload.selectedComponents) {
                    localSnapshot.selectedComponents =
                        snapshotPayload.selectedComponents
                }
                if (snapshotPayload.calculations) {
                    localSnapshot.calculations = snapshotPayload.calculations
                }
                if (snapshotPayload.uiPosition) {
                    localSnapshot.uiPosition = snapshotPayload.uiPosition
                }
                if (snapshotPayload.pendingAction) {
                    localSnapshot.pendingAction = snapshotPayload.pendingAction
                }

                set((state) => ({
                    snapshots: [localSnapshot, ...state.snapshots],
                    snapshotSyncError: null,
                }))

                try {
                    const response = await snapshotsApi.create(workspaceId, {
                        id: localSnapshot.id,
                        snapshotJson: snapshotPayload,
                        schemaVersion,
                        reason,
                    })
                    if (useAuthStore.getState().authEpoch !== startedAuthEpoch) {
                        return {
                            ok: false,
                            snapshot: null,
                            synced: false,
                            error: 'Session changed',
                        }
                    }
                    const syncedSnapshot = get().applySnapshotSynced(
                        workspaceId,
                        localSnapshot.id,
                        response
                    )

                    return {
                        ok: true,
                        snapshot: syncedSnapshot,
                        synced: true,
                    }
                } catch (err) {
                    if (useAuthStore.getState().authEpoch !== startedAuthEpoch) {
                        return {
                            ok: false,
                            snapshot: null,
                            synced: false,
                            error: 'Session changed',
                        }
                    }
                    const workspace = useWorkspaceStore
                        .getState()
                        .workspaces.find((w) => w.id === workspaceId)
                    useSyncQueueStore
                        .getState()
                        .enqueueSnapshotCreate(
                            workspaceId,
                            localSnapshot.id,
                            workspace?.currentServerVersion ?? 0
                        )
                    await flushPendingStorageOperations()
                    if (useAuthStore.getState().authEpoch !== startedAuthEpoch) {
                        return {
                            ok: false,
                            snapshot: null,
                            synced: false,
                            error: 'Session changed',
                        }
                    }
                    const message =
                        err instanceof ApiError
                            ? err.message
                            : err instanceof Error
                              ? err.message
                              : 'Unable to sync snapshot to server.'
                    set({ snapshotSyncError: message })
                    return {
                        ok: true,
                        snapshot: localSnapshot,
                        synced: false,
                        error: message,
                    }
                }
            },

            retryPendingSnapshotSync: async (workspaceId, snapshotId) => {
                if (!canModifyWorkspaceState(workspaceId)) {
                    return {
                        ok: false,
                        snapshot: null,
                        synced: false,
                        error: 'Viewers cannot sync snapshots in this workspace.',
                    }
                }

                const startedAuthEpoch = useAuthStore.getState().authEpoch
                const target = get().snapshots.find(
                    (item) =>
                        item.id === snapshotId &&
                        item.workspaceId === workspaceId
                )
                if (!target) {
                    return {
                        ok: false,
                        snapshot: null,
                        synced: false,
                        error: 'Snapshot not found in local storage.',
                    }
                }

                try {
                    const response = await snapshotsApi.create(workspaceId, {
                        id: target.id,
                        snapshotJson: buildSnapshotPayload(target),
                        schemaVersion: resolvePayloadSchemaVersion(target, 1),
                        reason: target.reason ?? 'manual',
                    })
                    if (useAuthStore.getState().authEpoch !== startedAuthEpoch) {
                        return {
                            ok: false,
                            snapshot: null,
                            synced: false,
                            error: 'Session changed',
                        }
                    }
                    const syncedSnapshot = get().applySnapshotSynced(
                        workspaceId,
                        target.id,
                        response
                    )

                    return {
                        ok: true,
                        snapshot: syncedSnapshot,
                        synced: true,
                    }
                } catch (err) {
                    if (useAuthStore.getState().authEpoch !== startedAuthEpoch) {
                        return {
                            ok: false,
                            snapshot: null,
                            synced: false,
                            error: 'Session changed',
                        }
                    }
                    if (err instanceof ApiError && err.status === 409) {
                        try {
                            const existing = await snapshotsApi.getById(
                                workspaceId,
                                target.id
                            )
                            if (
                                useAuthStore.getState().authEpoch !==
                                startedAuthEpoch
                            ) {
                                return {
                                    ok: false,
                                    snapshot: null,
                                    synced: false,
                                    error: 'Session changed',
                                }
                            }
                            const syncedSnapshot = get().applySnapshotSynced(
                                workspaceId,
                                target.id,
                                existing
                            )
                            return {
                                ok: true,
                                snapshot: syncedSnapshot,
                                synced: true,
                            }
                        } catch {
                            // Fall through to error return below
                        }
                    }
                    const message =
                        err instanceof Error
                            ? err.message
                            : 'Snapshot sync retry failed.'
                    set({ snapshotSyncError: message })
                    return {
                        ok: false,
                        snapshot: target,
                        synced: false,
                        error: message,
                    }
                }
            },

            fetchSnapshotByIdRemote: async (workspaceId, snapshotId) => {
                const startedAuthEpoch = useAuthStore.getState().authEpoch
                const response = await snapshotsApi.getById(
                    workspaceId,
                    snapshotId
                )
                const mapped = mapSnapshotResponse(response)

                if (
                    useAuthStore.getState().authEpoch !== startedAuthEpoch ||
                    isWorkspaceDeleted(workspaceId)
                ) {
                    return mapped
                }

                set((state) => ({
                    snapshots: upsertWorkspaceSnapshotList(
                        state.snapshots,
                        workspaceId,
                        mapped
                    ),
                }))

                return mapped
            },

            lookupSnapshotByVersion: async (workspaceId, version) => {
                const findCachedSnapshot = () =>
                    get().snapshots.find(
                        (s) =>
                            s.workspaceId === workspaceId &&
                            s.serverVersion === version
                    )

                const isNavigatorOffline =
                    typeof navigator !== 'undefined' &&
                    navigator.onLine === false

                if (isNavigatorOffline) {
                    const cached = findCachedSnapshot()
                    if (cached) {
                        return { snapshot: cached, source: 'cache' }
                    }
                    throw new Error(
                        `Offline — snapshot v${version} is not cached in local storage.`
                    )
                }

                const startedAuthEpoch = useAuthStore.getState().authEpoch
                try {
                    const response = await snapshotsApi.getByVersion(
                        workspaceId,
                        version
                    )
                    if (useAuthStore.getState().authEpoch !== startedAuthEpoch) {
                        throw new Error('Session changed')
                    }
                    const mapped = mapSnapshotResponse(response)

                    if (!isWorkspaceDeleted(workspaceId)) {
                        set((state) => ({
                            snapshots: upsertWorkspaceSnapshotList(
                                state.snapshots,
                                workspaceId,
                                mapped
                            ),
                        }))
                    }

                    return { snapshot: mapped, source: 'server' }
                } catch (err) {
                    const isServerUnavailable =
                        (err instanceof ApiError &&
                            (err.isNetworkError || err.status >= 500)) ||
                        err instanceof TypeError

                    if (
                        isServerUnavailable &&
                        useAuthStore.getState().authEpoch === startedAuthEpoch
                    ) {
                        const cached = findCachedSnapshot()
                        if (cached) {
                            return { snapshot: cached, source: 'cache' }
                        }
                        throw new Error(
                            `Server unavailable and snapshot v${version} is not cached in local storage.`,
                            { cause: err }
                        )
                    }
                    throw err
                }
            },

            fetchSnapshotByVersionRemote: async (workspaceId, version) => {
                const result = await get().lookupSnapshotByVersion(
                    workspaceId,
                    version
                )
                return result.snapshot
            },

            restoreSnapshotRemote: async (
                workspaceId,
                snapshotId,
                options = {}
            ) => {
                if (!workspaceId || !snapshotId) {
                    return {
                        ok: false,
                        error: 'Workspace or snapshot identifier is missing.',
                    }
                }

                const workspace = getWorkspaceForState(workspaceId)
                if (!canEditWorkspace(workspace?.role)) {
                    return {
                        ok: false,
                        error: 'Viewers cannot restore snapshots in this workspace.',
                    }
                }

                const target = get().snapshots.find(
                    (item) => item.id === snapshotId
                )
                if (!target) {
                    return {
                        ok: false,
                        error: 'The selected snapshot could not be found.',
                    }
                }
                if (target.workspaceId !== workspaceId) {
                    return {
                        ok: false,
                        error: 'The selected snapshot does not belong to this workspace.',
                    }
                }

                const startedAuthEpoch = useAuthStore.getState().authEpoch
                const result = get().restoreSnapshot(snapshotId)
                if (!result.ok) {
                    return result
                }

                options.onLocalRestored?.(result)

                // Persist restored state and queued SYNC_STATE to IndexedDB before server calls
                await flushPendingStorageOperations()

                if (useAuthStore.getState().authEpoch !== startedAuthEpoch) {
                    return result
                }

                if (options.syncPreRestoreBackup && result.backupSnapshot) {
                    const backup = result.backupSnapshot
                    try {
                        const response = await snapshotsApi.create(
                            workspaceId,
                            {
                                id: backup.id,
                                snapshotJson: buildSnapshotPayload(backup),
                                schemaVersion: resolvePayloadSchemaVersion(
                                    backup,
                                    workspace?.schemaVersion ?? 1
                                ),
                                reason: 'pre-restore',
                            }
                        )
                        if (
                            useAuthStore.getState().authEpoch !==
                            startedAuthEpoch
                        ) {
                            return result
                        }
                        const syncedBackup = get().applySnapshotSynced(
                            workspaceId,
                            backup.id,
                            response
                        )
                        return { ...result, backupSnapshot: syncedBackup }
                    } catch {
                        if (
                            useAuthStore.getState().authEpoch !==
                            startedAuthEpoch
                        ) {
                            return result
                        }
                        useSyncQueueStore
                            .getState()
                            .enqueueSnapshotCreate(
                                workspaceId,
                                backup.id,
                                workspace?.currentServerVersion ?? 0
                            )
                        await flushPendingStorageOperations()
                    }
                }

                return result
            },

            applySnapshotSynced: (workspaceId, tempOrServerId, response) => {
                const syncedSnapshot = mapSnapshotResponse(response)
                if (isWorkspaceDeleted(workspaceId)) {
                    return syncedSnapshot
                }
                const currentWorkspace = getWorkspaceForState(workspaceId)
                const priorSession = get().sessions[workspaceId]
                const previousBaseVersion =
                    priorSession?.baseServerVersion ??
                    currentWorkspace?.currentServerVersion ??
                    0
                const serverAdvancedWithoutDivergence =
                    response.serverVersion === previousBaseVersion + 1

                set((state) => {
                    const exists = state.snapshots.some(
                        (item) =>
                            item.id === tempOrServerId ||
                            item.id === syncedSnapshot.id
                    )
                    const nextSnapshots = exists
                        ? state.snapshots.map((item) =>
                              item.id === tempOrServerId ||
                              item.id === syncedSnapshot.id
                                  ? syncedSnapshot
                                  : item
                          )
                        : [syncedSnapshot, ...state.snapshots]

                    const existingSession = state.sessions[workspaceId]
                    const sessionMatchesSnapshot =
                        existingSession !== undefined &&
                        stableOperationalSerialize(
                            buildSnapshotPayload(existingSession)
                        ) ===
                            stableOperationalSerialize(
                                buildSnapshotPayload(syncedSnapshot)
                            )

                    const shouldReconcileSession =
                        Boolean(sessionMatchesSnapshot) &&
                        serverAdvancedWithoutDivergence

                    const nextBaseServerVersion =
                        serverAdvancedWithoutDivergence
                            ? response.serverVersion
                            : (existingSession?.baseServerVersion ??
                              previousBaseVersion)

                    return {
                        snapshots: nextSnapshots,
                        sessions: existingSession
                            ? {
                                  ...state.sessions,
                                  [workspaceId]: {
                                      ...existingSession,
                                      baseServerVersion: nextBaseServerVersion,
                                      dirty: shouldReconcileSession
                                          ? false
                                          : existingSession.dirty,
                                  },
                              }
                            : state.sessions,
                        snapshotSyncError: null,
                    }
                })

                useWorkspaceStore
                    .getState()
                    .setWorkspaceServerVersion(
                        workspaceId,
                        response.serverVersion,
                        response.createdAt
                    )

                useSyncQueueStore.getState().removeSnapshotItem(tempOrServerId)
                useSyncQueueStore.getState().removeSnapshotItem(syncedSnapshot.id)

                const updatedSession = get().sessions[workspaceId]
                if (updatedSession?.dirty) {
                    if (serverAdvancedWithoutDivergence) {
                        useSyncQueueStore
                            .getState()
                            .updateQueuedStateBaseVersion(
                                workspaceId,
                                response.serverVersion
                            )
                    }
                } else {
                    useSyncQueueStore
                        .getState()
                        .clearWorkspaceStateSync(workspaceId)
                }

                return syncedSnapshot
            },

            applySyncSuccess: (workspaceId, response) => {
                if (isWorkspaceDeleted(workspaceId)) {
                    return
                }
                const syncedSnapshot = response.snapshot
                    ? mapSnapshotResponse(response.snapshot)
                    : null

                set((state) => {
                    const existingSession = state.sessions[workspaceId]
                    const hasNewerEdits =
                        existingSession !== undefined &&
                        (existingSession.localRevision ?? 0) >
                            response.localRevision

                    let nextSnapshots = state.snapshots
                    if (syncedSnapshot) {
                        const exists = state.snapshots.some(
                            (item) => item.id === syncedSnapshot.id
                        )
                        nextSnapshots = exists
                            ? state.snapshots.map((item) =>
                                  item.id === syncedSnapshot.id
                                      ? syncedSnapshot
                                      : item
                              )
                            : [syncedSnapshot, ...state.snapshots]
                    }

                    const nextSessionSchemaVersion = existingSession
                        ? Math.max(
                              resolvePayloadSchemaVersion(existingSession, 1),
                              response.schemaVersion ?? 1
                          )
                        : 1

                    return {
                        snapshots: nextSnapshots,
                        sessions: existingSession
                            ? {
                                  ...state.sessions,
                                  [workspaceId]: {
                                      ...existingSession,
                                      baseServerVersion: Math.max(
                                          existingSession.baseServerVersion ?? 0,
                                          response.resultingServerVersion
                                      ),
                                      ...(nextSessionSchemaVersion > 1
                                          ? {
                                                schemaVersion:
                                                    nextSessionSchemaVersion,
                                            }
                                          : {}),
                                      dirty: hasNewerEdits,
                                      lastSaved: response.createdAt,
                                  },
                              }
                            : state.sessions,
                        snapshotSyncError: null,
                    }
                })

                useWorkspaceStore
                    .getState()
                    .setWorkspaceServerVersion(
                        workspaceId,
                        response.resultingServerVersion,
                        response.createdAt
                    )
            },

            applyResolvedConflictState: (
                workspaceId,
                payload,
                serverVersion,
                resolvedSnapshot,
                resolvedConflictId
            ) => {
                const syncedSnapshot = resolvedSnapshot
                    ? mapSnapshotResponse(resolvedSnapshot)
                    : null

                set((state) => {
                    const existingSession =
                        state.sessions[workspaceId] ?? DEFAULT_SESSION

                    let nextSnapshots = state.snapshots
                    if (syncedSnapshot) {
                        const exists = state.snapshots.some(
                            (item) => item.id === syncedSnapshot.id
                        )
                        nextSnapshots = exists
                            ? state.snapshots.map((item) =>
                                  item.id === syncedSnapshot.id
                                      ? syncedSnapshot
                                      : item
                              )
                            : [syncedSnapshot, ...state.snapshots]
                    }

                    let nextMergeDrafts = state.mergeDrafts
                    if (
                        resolvedConflictId &&
                        Object.prototype.hasOwnProperty.call(
                            state.mergeDrafts,
                            resolvedConflictId
                        )
                    ) {
                        nextMergeDrafts = { ...state.mergeDrafts }
                        delete nextMergeDrafts[resolvedConflictId]
                    }

                    const resolvedSource: OperationalStateSource = {
                        ...payload,
                        schemaVersion:
                            resolvedSnapshot?.schemaVersion ??
                            (hasExtendedOperationalState(payload) ? 2 : 1),
                    }

                    return {
                        snapshots: nextSnapshots,
                        mergeDrafts: nextMergeDrafts,
                        sessions: {
                            ...state.sessions,
                            [workspaceId]: buildSessionFromOperational(
                                resolvedSource,
                                {
                                    lastSaved: new Date().toISOString(),
                                    baseServerVersion: serverVersion,
                                    localRevision:
                                        existingSession.localRevision ?? 0,
                                    dirty: false,
                                }
                            ),
                        },
                        snapshotSyncError: null,
                    }
                })

                useWorkspaceStore
                    .getState()
                    .setWorkspaceServerVersion(
                        workspaceId,
                        serverVersion,
                        resolvedSnapshot?.createdAt
                    )
            },

            setMergeDraft: (conflictId, draft) => {
                if (!conflictId || !draft.workspaceId) return
                set((state) => ({
                    mergeDrafts: {
                        ...state.mergeDrafts,
                        [conflictId]: {
                            ...draft,
                            updatedAt: new Date().toISOString(),
                        },
                    },
                }))
            },

            clearMergeDraft: (conflictId) => {
                if (!conflictId) return
                set((state) => {
                    if (
                        !Object.prototype.hasOwnProperty.call(
                            state.mergeDrafts,
                            conflictId
                        )
                    ) {
                        return state
                    }
                    const nextMergeDrafts = { ...state.mergeDrafts }
                    delete nextMergeDrafts[conflictId]
                    return { mergeDrafts: nextMergeDrafts }
                })
            },

            clearWorkspaceMergeDrafts: (workspaceId) => {
                if (!workspaceId) return
                set((state) => {
                    let changed = false
                    const nextMergeDrafts: Record<
                        string,
                        ConflictMergeDraft | undefined
                    > = {}
                    for (const [cId, draft] of Object.entries(
                        state.mergeDrafts
                    )) {
                        if (draft?.workspaceId === workspaceId) {
                            changed = true
                        } else if (draft) {
                            nextMergeDrafts[cId] = draft
                        }
                    }
                    return changed ? { mergeDrafts: nextMergeDrafts } : state
                })
            },

            removeWorkspaceState: (workspaceId) => {
                if (!workspaceId) return
                headSnapshotFetchSeq.delete(workspaceId)
                snapshotPaginationFetchSeq.delete(workspaceId)
                recoveryEventFetchSeq.delete(workspaceId)
                set((state) => {
                    const hasSession = Object.prototype.hasOwnProperty.call(
                        state.sessions,
                        workspaceId
                    )
                    const nextSnapshots = state.snapshots.filter(
                        (item) => item.workspaceId !== workspaceId
                    )
                    const hasSnapPage = Object.prototype.hasOwnProperty.call(
                        state.snapshotPaginationByWorkspace,
                        workspaceId
                    )
                    const hasEvents = Object.prototype.hasOwnProperty.call(
                        state.recoveryEventsByWorkspace,
                        workspaceId
                    )
                    const hasEventPage = Object.prototype.hasOwnProperty.call(
                        state.recoveryEventPaginationByWorkspace,
                        workspaceId
                    )
                    const hasPendingEditor =
                        Object.prototype.hasOwnProperty.call(
                            state.pendingEditorWorkspaces,
                            workspaceId
                        )
                    const hasMergeDraft = Object.values(state.mergeDrafts).some(
                        (draft) => draft?.workspaceId === workspaceId
                    )

                    if (
                        !hasSession &&
                        nextSnapshots.length === state.snapshots.length &&
                        !hasSnapPage &&
                        !hasEvents &&
                        !hasEventPage &&
                        !hasPendingEditor &&
                        !hasMergeDraft
                    ) {
                        return state
                    }

                    const nextSessions = { ...state.sessions }
                    delete nextSessions[workspaceId]
                    const nextSnapPages = {
                        ...state.snapshotPaginationByWorkspace,
                    }
                    delete nextSnapPages[workspaceId]
                    const nextEvents = { ...state.recoveryEventsByWorkspace }
                    delete nextEvents[workspaceId]
                    const nextEventPages = {
                        ...state.recoveryEventPaginationByWorkspace,
                    }
                    delete nextEventPages[workspaceId]
                    const nextPendingEditors = {
                        ...state.pendingEditorWorkspaces,
                    }
                    delete nextPendingEditors[workspaceId]
                    const nextMergeDrafts: Record<
                        string,
                        ConflictMergeDraft | undefined
                    > = {}
                    for (const [cId, draft] of Object.entries(
                        state.mergeDrafts
                    )) {
                        if (draft && draft.workspaceId !== workspaceId) {
                            nextMergeDrafts[cId] = draft
                        }
                    }

                    return {
                        sessions: nextSessions,
                        snapshots: nextSnapshots,
                        snapshotPaginationByWorkspace: nextSnapPages,
                        recoveryEventsByWorkspace: nextEvents,
                        recoveryEventPaginationByWorkspace: nextEventPages,
                        pendingEditorWorkspaces: nextPendingEditors,
                        mergeDrafts: nextMergeDrafts,
                    }
                })
            },

            pruneOrphanedState: (validWorkspaceIds) => {
                set((state) => {
                    const nextSnapshots = state.snapshots.filter((item) =>
                        validWorkspaceIds.has(item.workspaceId)
                    )
                    let changed =
                        nextSnapshots.length !== state.snapshots.length
                    const nextSessions: Record<
                        string,
                        WorkspaceSession | undefined
                    > = {}
                    for (const [wsId, session] of Object.entries(
                        state.sessions
                    )) {
                        if (validWorkspaceIds.has(wsId)) {
                            nextSessions[wsId] = session
                        } else {
                            changed = true
                        }
                    }

                    const nextSnapPages: Record<
                        string,
                        WorkspacePaginationMeta | undefined
                    > = {}
                    for (const [wsId, meta] of Object.entries(
                        state.snapshotPaginationByWorkspace
                    )) {
                        if (validWorkspaceIds.has(wsId)) {
                            nextSnapPages[wsId] = meta
                        } else {
                            changed = true
                        }
                    }

                    const nextEvents: Record<
                        string,
                        RecoveryEventResponse[] | undefined
                    > = {}
                    for (const [wsId, events] of Object.entries(
                        state.recoveryEventsByWorkspace
                    )) {
                        if (validWorkspaceIds.has(wsId)) {
                            nextEvents[wsId] = events
                        } else {
                            changed = true
                        }
                    }

                    const nextEventPages: Record<
                        string,
                        WorkspacePaginationMeta | undefined
                    > = {}
                    for (const [wsId, meta] of Object.entries(
                        state.recoveryEventPaginationByWorkspace
                    )) {
                        if (validWorkspaceIds.has(wsId)) {
                            nextEventPages[wsId] = meta
                        } else {
                            changed = true
                        }
                    }

                    const nextMergeDrafts: Record<
                        string,
                        ConflictMergeDraft | undefined
                    > = {}
                    for (const [cId, draft] of Object.entries(
                        state.mergeDrafts
                    )) {
                        if (draft && validWorkspaceIds.has(draft.workspaceId)) {
                            nextMergeDrafts[cId] = draft
                        } else if (draft) {
                            changed = true
                        }
                    }

                    if (!changed) {
                        return state
                    }

                    return {
                        sessions: nextSessions,
                        snapshots: nextSnapshots,
                        snapshotPaginationByWorkspace: nextSnapPages,
                        recoveryEventsByWorkspace: nextEvents,
                        recoveryEventPaginationByWorkspace: nextEventPages,
                        mergeDrafts: nextMergeDrafts,
                    }
                })
            },

            resetForAccountTransition: () => {
                headSnapshotFetchSeq.clear()
                snapshotPaginationFetchSeq.clear()
                recoveryEventFetchSeq.clear()
                runWithPersistenceSuppressed(() => {
                    set({
                        sessions: {},
                        snapshots: [],
                        snapshotPaginationByWorkspace: {},
                        recoveryEventsByWorkspace: {},
                        recoveryEventPaginationByWorkspace: {},
                        pendingEditorWorkspaces: {},
                        mergeDrafts: {},
                        recoveryCount: 0,
                        isLoadingSnapshots: false,
                        snapshotSyncError: null,
                        isLoadingRecoveryEvents: false,
                        recoveryEventsError: null,
                    })
                })
            },
        }),
        {
            name: STATE_ENGINE_STORAGE_KEY,
            storage: createJSONStorage(() => indexedDbStorage),
            partialize: (state) => ({
                sessions: state.sessions,
                snapshots: state.snapshots,
                mergeDrafts: state.mergeDrafts,
                recoveryCount: state.recoveryCount,
            }),
            onRehydrateStorage: () => {
                const capturedEpoch = getActiveStorageScope().epoch
                return (_state, error) => {
                    const message = error
                        ? error instanceof Error
                            ? error.message
                            : 'Failed to load workspace state from IndexedDB'
                        : null
                    useStorageStatusStore
                        .getState()
                        .markHydrated(
                            STATE_ENGINE_STORAGE_KEY,
                            message,
                            capturedEpoch
                        )
                }
            },
        }
    )
)

onWorkspaceDeleted((workspaceId) => {
    useWorkspaceStateStore.getState().removeWorkspaceState(workspaceId)
})

onWorkspaceCatalogSynced((validWorkspaceIds) => {
    useWorkspaceStateStore.getState().pruneOrphanedState(validWorkspaceIds)
})

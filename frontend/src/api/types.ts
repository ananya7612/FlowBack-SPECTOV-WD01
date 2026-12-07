export interface ApiErrorResponse {
    status: number
    error: string
    message: string
    path: string
    timestamp: string
    validationErrors?: Record<string, string> | null
}

export interface UserResponse {
    id: string
    email: string
    displayName: string
    active: boolean
    createdAt: string
    updatedAt: string
}

export interface AuthResponse {
    accessToken: string
    refreshToken: string
    tokenType: string
    expiresIn: number
    sessionId: string
    user: UserResponse
}

export interface LogoutResponse {
    message: string
    sessionId: string
}

export interface DeviceSessionResponse {
    id: string
    deviceLabel: string | null
    lastSeenAt: string
    expiresAt: string
    createdAt: string
    currentSession: boolean
}

export interface RegisterRequest {
    email: string
    password: string
    displayName: string
}

export interface LoginRequest {
    email: string
    password: string
    deviceLabel?: string
}

export interface RefreshTokenRequest {
    refreshToken: string
}

export type WorkspaceRole = 'OWNER' | 'EDITOR' | 'VIEWER'

export interface WorkspaceResponse {
    id: string
    name: string
    dashboardId: string
    clientSlug: string
    currentServerVersion: number
    schemaVersion: number
    role: WorkspaceRole | string
    createdAt: string
    updatedAt: string
}

export interface CreateWorkspaceRequest {
    id?: string
    name: string
    dashboardId?: string
    clientSlug?: string
    schemaVersion?: number
}

export interface UpdateWorkspaceRequest {
    name: string
    dashboardId?: string
    clientSlug?: string
    schemaVersion?: number
}

export interface PagedResponse<T> {
    content: T[]
    page: number
    size: number
    totalElements: number
    totalPages: number
}

export type WorkflowStage = 'analysis' | 'review' | 'ready'

export interface SelectedComponentsState {
    chartMetric?: 'revenue' | 'orders'
    selectedRegion?: string | null
    activeSection?: string | null
}

export interface CalculationState {
    growthAdjustmentPct?: number
    targetMarginPct?: number
    projectedRevenue?: number
    estimatedMargin?: number
}

export interface UiPositionState {
    scrollY?: number
    notesSelectionStart?: number
    notesSelectionEnd?: number
}

export interface PendingActionMetadata {
    type: string
    targetId?: string | null
    label?: string
    updatedAt?: string
}

export interface WorkspaceSnapshotPayload {
    period?: string
    notes?: string
    scrollY?: number
    workflowStage?: WorkflowStage
    selectedComponents?: SelectedComponentsState
    calculations?: CalculationState
    uiPosition?: UiPositionState
    pendingAction?: PendingActionMetadata | null
    description?: string
    reason?: string
    [key: string]: unknown
}

export interface CreateSnapshotRequest {
    id?: string
    snapshotJson: WorkspaceSnapshotPayload
    schemaVersion?: number
    reason?: string
}

export interface WorkspaceSnapshotResponse {
    id: string
    workspaceId: string
    serverVersion: number
    schemaVersion: number
    snapshotJson: WorkspaceSnapshotPayload
    reason: string | null
    createdByUserId: string
    deviceSessionId: string | null
    createdAt: string
}

export type SyncOutcome = 'SUCCESS' | 'CONFLICT'

export interface SyncRequest {
    idempotencyKey: string
    baseServerVersion: number
    localRevision: number
    schemaVersion: number
    snapshotJson: WorkspaceSnapshotPayload
}

export type ConflictStatus = 'OPEN' | 'RESOLVED'

export type ConflictResolutionStrategy =
    | 'KEEP_SERVER'
    | 'KEEP_CLIENT'
    | 'MERGE'

export interface ConflictResponse {
    id: string
    workspaceId: string
    syncOperationId: string | null
    baseServerVersion: number
    serverVersion: number
    serverSnapshotId: string | null
    serverSnapshotJson: WorkspaceSnapshotPayload | null
    clientSnapshotJson: WorkspaceSnapshotPayload
    status: ConflictStatus | string
    resolutionStrategy: ConflictResolutionStrategy | string | null
    resolvedSnapshotId: string | null
    resolvedByUserId: string | null
    createdAt: string
    resolvedAt: string | null
}

export interface SyncResponse {
    syncOperationId: string
    workspaceId: string
    idempotencyKey: string
    outcome: SyncOutcome | string
    responseStatus: number
    baseServerVersion: number
    localRevision: number
    resultingServerVersion: number
    schemaVersion: number
    snapshotId: string | null
    snapshot: WorkspaceSnapshotResponse | null
    conflict: ConflictResponse | null
    createdAt: string
}

export interface ResolveConflictRequest {
    strategy: ConflictResolutionStrategy
    mergedSnapshotJson?: WorkspaceSnapshotPayload
    schemaVersion?: number
}

export type RecoveryEventType =
    | 'SYNC_SUCCESS'
    | 'SYNC_CONFLICT'
    | 'CONFLICT_RESOLVED'

export interface RecoveryEventResponse {
    id: string
    workspaceId: string
    actorUserId: string
    deviceSessionId: string | null
    eventType: RecoveryEventType | string
    sourceSnapshotId: string | null
    targetSnapshotId: string | null
    detailsJson: Record<string, unknown> | null
    createdAt: string
}

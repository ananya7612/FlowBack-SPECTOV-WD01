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

export interface WorkspaceSnapshotPayload {
    period?: string
    notes?: string
    scrollY?: number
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

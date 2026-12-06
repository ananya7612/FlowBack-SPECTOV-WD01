import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import {
    render,
    screen,
    fireEvent,
    waitFor,
} from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import LoginPage from '../pages/LoginPage'
import RegisterPage from '../pages/RegisterPage'
import Dashboard from '../pages/Dashboard'
import WorkspacePage from '../pages/WorkspacePage'
import {
    ProtectedRoute,
    PublicOnlyRoute,
} from '../components/auth/ProtectedRoute'
import { useAuthStore, AUTH_STORAGE_KEY } from '../store/authStore'
import {
    useWorkspaceStore,
    WORKSPACES_STORAGE_KEY,
} from '../store/workspaceStore'
import {
    useWorkspaceStateStore,
    STATE_ENGINE_STORAGE_KEY,
} from '../store/workspaceStateStore'
import { useStorageStatusStore } from '../store/storageStatusStore'
import {
    SYNC_QUEUE_STORAGE_KEY,
    useSyncQueueStore,
} from '../store/syncQueueStore'
import { resetApiClientForTests } from '../api/client'
import { resetSyncEngineForTests } from '../services/syncEngine'
import type { AuthResponse, UserResponse, WorkspaceResponse } from '../api/types'

const mockUser: UserResponse = {
    id: '11111111-1111-1111-1111-111111111111',
    email: 'alex@flowback.dev',
    displayName: 'Alex Morgan',
    active: true,
    createdAt: '2026-12-01T10:00:00',
    updatedAt: '2026-12-01T10:00:00',
}

const mockAuthResponse: AuthResponse = {
    accessToken: 'jwt-access-token',
    refreshToken: 'opaque-refresh-token',
    tokenType: 'Bearer',
    expiresIn: 900,
    sessionId: '22222222-2222-2222-2222-222222222222',
    user: mockUser,
}

function jsonResponse(body: unknown, status = 200): Response {
    return new Response(JSON.stringify(body), {
        status,
        headers: { 'Content-Type': 'application/json' },
    })
}

function renderTestApp(initialEntries: string[]) {
    return render(
        <MemoryRouter initialEntries={initialEntries}>
            <Routes>
                <Route element={<PublicOnlyRoute />}>
                    <Route path="/login" element={<LoginPage />} />
                    <Route path="/register" element={<RegisterPage />} />
                </Route>
                <Route element={<ProtectedRoute />}>
                    <Route path="/" element={<Dashboard />} />
                    <Route path="/workspace/:id" element={<WorkspacePage />} />
                </Route>
            </Routes>
        </MemoryRouter>
    )
}

describe('Milestone 4 auth, workspace, and snapshot integration', () => {
    const fetchMock = vi.fn<typeof fetch>()

    beforeEach(() => {
        resetApiClientForTests()
        resetSyncEngineForTests()
        window.localStorage.removeItem(AUTH_STORAGE_KEY)
        fetchMock.mockReset()
        vi.stubGlobal('fetch', fetchMock)

        useAuthStore.setState({
            accessToken: null,
            refreshToken: null,
            sessionId: null,
            user: null,
            isAuthenticated: false,
            isBootstrapping: false,
            hasBootstrapped: true,
            isSubmitting: false,
            authError: null,
            validationErrors: null,
        })

        useWorkspaceStore.setState({
            workspaces: [],
            isLoadingRemote: false,
            remoteError: null,
            pagination: null,
            lastSyncedAt: null,
        })

        useWorkspaceStateStore.setState({
            sessions: {},
            snapshots: [],
            snapshotPaginationByWorkspace: {},
            recoveryEventsByWorkspace: {},
            recoveryEventPaginationByWorkspace: {},
            pendingEditorWorkspaces: {},
            recoveryCount: 0,
            isLoadingSnapshots: false,
            snapshotSyncError: null,
            isLoadingRecoveryEvents: false,
            recoveryEventsError: null,
        })

        useSyncQueueStore.getState().resetForTests()

        useStorageStatusStore
            .getState()
            .resetKeyForTests(WORKSPACES_STORAGE_KEY, true)
        useStorageStatusStore
            .getState()
            .resetKeyForTests(STATE_ENGINE_STORAGE_KEY, true)
        useStorageStatusStore
            .getState()
            .resetKeyForTests(SYNC_QUEUE_STORAGE_KEY, true)
    })

    afterEach(() => {
        resetSyncEngineForTests()
        vi.unstubAllGlobals()
    })

    it('redirects unauthenticated users to /login and supports sign-in to Dashboard', async () => {
        const backendWorkspace: WorkspaceResponse = {
            id: '33333333-3333-3333-3333-333333333333',
            name: 'Server Synced Workspace',
            dashboardId: 'sales-analytics',
            clientSlug: 'server-synced',
            currentServerVersion: 2,
            schemaVersion: 1,
            role: 'OWNER',
            createdAt: '2026-12-01T12:00:00',
            updatedAt: '2026-12-02T12:00:00',
        }

        fetchMock.mockImplementation(async (input) => {
            const url = String(input)
            if (url.endsWith('/v1/auth/login')) {
                return jsonResponse(mockAuthResponse, 200)
            }
            if (url.includes('/v1/workspaces')) {
                return jsonResponse({
                    content: [backendWorkspace],
                    page: 0,
                    size: 12,
                    totalElements: 1,
                    totalPages: 1,
                })
            }
            return jsonResponse({}, 404)
        })

        renderTestApp(['/'])

        expect(
            screen.getByRole('heading', { name: /sign in/i })
        ).toBeInTheDocument()

        fireEvent.change(screen.getByLabelText(/^email$/i), {
            target: { value: 'alex@flowback.dev' },
        })
        fireEvent.change(screen.getByLabelText(/^password$/i), {
            target: { value: 'StrongPass123!' },
        })
        fireEvent.click(screen.getByRole('button', { name: /sign in/i }))

        await waitFor(() => {
            expect(
                screen.getAllByText('Server Synced Workspace').length
            ).toBeGreaterThanOrEqual(1)
        })

        expect(screen.getByText('Alex Morgan')).toBeInTheDocument()
        expect(screen.getByText('OWNER')).toBeInTheDocument()
        expect(screen.queryByText('Demo workspace')).not.toBeInTheDocument()
    })

    it('registers a new account and creates a workspace via backend API', async () => {
        let workspacesList: WorkspaceResponse[] = []

        fetchMock.mockImplementation(async (input, init) => {
            const url = String(input)
            if (url.endsWith('/v1/auth/register')) {
                return jsonResponse(mockUser, 201)
            }
            if (url.endsWith('/v1/auth/login')) {
                return jsonResponse(mockAuthResponse, 200)
            }
            if (url.includes('/v1/workspaces') && init?.method === 'POST') {
                const body = JSON.parse(String(init.body)) as {
                    name: string
                    clientSlug?: string
                }
                const created: WorkspaceResponse = {
                    id: '44444444-4444-4444-4444-444444444444',
                    name: body.name,
                    dashboardId: 'sales-analytics',
                    clientSlug: body.clientSlug ?? 'created-slug',
                    currentServerVersion: 0,
                    schemaVersion: 1,
                    role: 'OWNER',
                    createdAt: '2026-12-02T12:00:00',
                    updatedAt: '2026-12-02T12:00:00',
                }
                workspacesList = [created, ...workspacesList]
                return jsonResponse(created, 201)
            }
            if (url.includes('/v1/workspaces')) {
                return jsonResponse({
                    content: workspacesList,
                    page: 0,
                    size: 12,
                    totalElements: workspacesList.length,
                    totalPages: workspacesList.length > 0 ? 1 : 0,
                })
            }
            return jsonResponse({}, 404)
        })

        renderTestApp(['/register'])

        fireEvent.change(screen.getByLabelText(/display name/i), {
            target: { value: 'Alex Morgan' },
        })
        fireEvent.change(screen.getByLabelText(/^email$/i), {
            target: { value: 'alex@flowback.dev' },
        })
        fireEvent.change(screen.getByLabelText(/^password$/i), {
            target: { value: 'StrongPass123!' },
        })
        fireEvent.click(
            screen.getByRole('button', { name: /create account/i })
        )

        await waitFor(() => {
            expect(screen.getByText(/no workspaces yet/i)).toBeInTheDocument()
        })

        fireEvent.click(screen.getByRole('button', { name: /new workspace/i }))
        fireEvent.change(
            screen.getByPlaceholderText(/e\.g\. annual sales report/i),
            { target: { value: 'Q1 Recovery Board' } }
        )
        fireEvent.click(
            screen.getByRole('button', { name: /^create workspace$/i })
        )

        await waitFor(() => {
            expect(
                screen.getAllByText('Q1 Recovery Board').length
            ).toBeGreaterThanOrEqual(1)
        })
    })

    it('logs out cleanly from Topbar and clears auth session', async () => {
        useAuthStore.getState().setSessionFromAuthResponse(mockAuthResponse)

        fetchMock.mockImplementation(async (input) => {
            const url = String(input)
            if (url.endsWith('/v1/auth/logout')) {
                return jsonResponse({
                    message: 'Logged out',
                    sessionId: mockAuthResponse.sessionId,
                })
            }
            if (url.includes('/v1/workspaces')) {
                return jsonResponse({
                    content: [],
                    page: 0,
                    size: 12,
                    totalElements: 0,
                    totalPages: 0,
                })
            }
            return jsonResponse({}, 404)
        })

        renderTestApp(['/'])

        await waitFor(() => {
            expect(
                screen.getByRole('button', { name: /sign out/i })
            ).toBeInTheDocument()
        })

        fireEvent.click(screen.getByRole('button', { name: /sign out/i }))

        await waitFor(() => {
            expect(
                screen.getByRole('heading', { name: /sign in/i })
            ).toBeInTheDocument()
        })
        expect(useAuthStore.getState().isAuthenticated).toBe(false)
    })

    it('enforces VIEWER read-only mode on WorkspacePage', async () => {
        useAuthStore.getState().setSessionFromAuthResponse(mockAuthResponse)

        const viewerWorkspace: WorkspaceResponse = {
            id: '55555555-5555-5555-5555-555555555555',
            name: 'Shared Audit Workspace',
            dashboardId: 'sales-analytics',
            clientSlug: 'shared-audit',
            currentServerVersion: 4,
            schemaVersion: 1,
            role: 'VIEWER',
            createdAt: '2026-12-01T12:00:00',
            updatedAt: '2026-12-02T12:00:00',
        }

        fetchMock.mockImplementation(async (input) => {
            const url = String(input)
            if (url.includes('/snapshots')) {
                return jsonResponse({
                    content: [],
                    page: 0,
                    size: 20,
                    totalElements: 0,
                    totalPages: 0,
                })
            }
            if (url.includes(viewerWorkspace.id)) {
                return jsonResponse(viewerWorkspace)
            }
            return jsonResponse({}, 404)
        })

        renderTestApp([`/workspace/${viewerWorkspace.id}`])

        await waitFor(() => {
            expect(
                screen.getByText('Shared Audit Workspace')
            ).toBeInTheDocument()
        })

        expect(screen.getByText(/read-only access \(viewer\)/i)).toBeInTheDocument()
        expect(screen.getByLabelText(/analyst notes/i)).toHaveAttribute(
            'readonly'
        )
        expect(screen.getByLabelText(/analytics period/i)).toBeDisabled()
        expect(
            screen.getAllByRole('button', { name: /save snapshot/i })[0]
        ).toBeDisabled()
        expect(
            screen.queryByRole('button', { name: /^delete$/i })
        ).not.toBeInTheDocument()
    })

    it('hides snapshot Restore actions in UI for VIEWER (timeline and Inspect modal) and preserves read-only state', async () => {
        useAuthStore.getState().setSessionFromAuthResponse(mockAuthResponse)

        const viewerWorkspace: WorkspaceResponse = {
            id: '55555555-5555-5555-5555-555555555556',
            name: 'Viewer Snapshot Audit',
            dashboardId: 'sales-analytics',
            clientSlug: 'viewer-snap',
            currentServerVersion: 2,
            schemaVersion: 1,
            role: 'VIEWER',
            createdAt: '2026-12-01T12:00:00',
            updatedAt: '2026-12-02T12:00:00',
        }

        const remoteSnap = {
            id: 'snap-viewer-remote-1',
            workspaceId: viewerWorkspace.id,
            serverVersion: 1,
            schemaVersion: 1,
            snapshotJson: {
                period: '3',
                notes: 'Historical v1 viewer snapshot',
                scrollY: 140,
            },
            reason: 'manual',
            createdByUserId: mockUser.id,
            deviceSessionId: mockAuthResponse.sessionId,
            createdAt: '2026-12-01T11:00:00',
        }

        fetchMock.mockImplementation(async (input) => {
            const url = String(input)
            if (url.includes(`/snapshots/${remoteSnap.id}`)) {
                return jsonResponse(remoteSnap)
            }
            if (url.includes('/snapshots')) {
                return jsonResponse({
                    content: [remoteSnap],
                    page: 0,
                    size: 20,
                    totalElements: 1,
                    totalPages: 1,
                })
            }
            if (url.includes(viewerWorkspace.id)) {
                return jsonResponse(viewerWorkspace)
            }
            return jsonResponse({}, 404)
        })

        renderTestApp([`/workspace/${viewerWorkspace.id}`])

        await waitFor(() => {
            expect(
                screen.getByText('Historical v1 viewer snapshot')
            ).toBeInTheDocument()
        })

        // Timeline must NOT render Restore for VIEWER
        expect(
            screen.queryByRole('button', { name: /^restore$/i })
        ).not.toBeInTheDocument()

        // Inspect modal works read-only and must NOT render Restore Snapshot for VIEWER
        fireEvent.click(screen.getByRole('button', { name: /^inspect$/i }))
        await waitFor(() => {
            expect(screen.getByText(/snapshot details/i)).toBeInTheDocument()
        })
        expect(
            screen.queryByRole('button', { name: /restore snapshot/i })
        ).not.toBeInTheDocument()
    })

    it('allows EDITOR and OWNER to restore snapshots via UI, preserving server version, marking dirty, and queuing SYNC_STATE', async () => {
        useAuthStore.getState().setSessionFromAuthResponse(mockAuthResponse)

        const editorWorkspace: WorkspaceResponse = {
            id: '77777777-7777-7777-7777-777777777777',
            name: 'Editor Collaborative Workspace',
            dashboardId: 'sales-analytics',
            clientSlug: 'editor-collab',
            currentServerVersion: 4,
            schemaVersion: 1,
            role: 'EDITOR',
            createdAt: '2026-12-01T12:00:00',
            updatedAt: '2026-12-02T12:00:00',
        }

        const v1Snapshot = {
            id: 'snap-editor-v1',
            workspaceId: editorWorkspace.id,
            serverVersion: 1,
            schemaVersion: 1,
            snapshotJson: {
                period: '3',
                notes: 'Restored Q1 notes',
                scrollY: 180,
            },
            reason: 'manual',
            createdByUserId: mockUser.id,
            deviceSessionId: mockAuthResponse.sessionId,
            createdAt: '2026-12-01T09:00:00',
        }

        const v4Snapshot = {
            id: 'snap-editor-v4',
            workspaceId: editorWorkspace.id,
            serverVersion: 4,
            schemaVersion: 1,
            snapshotJson: {
                period: '12',
                notes: 'Latest Q4 notes',
                scrollY: 320,
            },
            reason: 'manual',
            createdByUserId: mockUser.id,
            deviceSessionId: mockAuthResponse.sessionId,
            createdAt: '2026-12-02T09:00:00',
        }

        fetchMock.mockImplementation(async (input, init) => {
            const url = String(input)
            if (url.includes('/snapshots') && init?.method === 'POST') {
                return jsonResponse(
                    {
                        id: 'snap-backup-5',
                        workspaceId: editorWorkspace.id,
                        serverVersion: 5,
                        schemaVersion: 1,
                        snapshotJson: {
                            period: '12',
                            notes: 'Latest Q4 notes',
                            scrollY: 320,
                        },
                        reason: 'pre-restore',
                        createdByUserId: mockUser.id,
                        deviceSessionId: mockAuthResponse.sessionId,
                        createdAt: '2026-12-02T12:00:00',
                    },
                    201
                )
            }
            if (url.includes('/snapshots')) {
                return jsonResponse({
                    content: [v4Snapshot, v1Snapshot],
                    page: 0,
                    size: 20,
                    totalElements: 2,
                    totalPages: 1,
                })
            }
            if (url.includes(editorWorkspace.id)) {
                return jsonResponse(editorWorkspace)
            }
            return jsonResponse({}, 404)
        })

        renderTestApp([`/workspace/${editorWorkspace.id}`])

        await waitFor(() => {
            expect(
                screen.getByDisplayValue('Latest Q4 notes')
            ).toBeInTheDocument()
        })

        const restoreButtons = screen.getAllByRole('button', {
            name: /^restore$/i,
        })
        expect(restoreButtons.length).toBeGreaterThanOrEqual(2)
        // Second snapshot in sorted descending list is v1Snapshot
        fireEvent.click(restoreButtons[1]!)

        await waitFor(() => {
            expect(
                screen.getByDisplayValue('Restored Q1 notes')
            ).toBeInTheDocument()
        })

        expect(
            (screen.getByLabelText(/analytics period/i) as HTMLSelectElement)
                .value
        ).toBe('3')

        await waitFor(
            () => {
                expect(
                    useWorkspaceStateStore.getState().sessions[
                        editorWorkspace.id
                    ]
                ).toMatchObject({
                    period: '3',
                    notes: 'Restored Q1 notes',
                    scrollY: 180,
                    baseServerVersion: 5,
                    localRevision: 1,
                    dirty: true,
                })
            },
            { timeout: 3000 }
        )

        const queued = useSyncQueueStore
            .getState()
            .items.filter(
                (i) =>
                    i.workspaceId === editorWorkspace.id &&
                    i.type === 'SYNC_STATE'
            )
        expect(queued).toHaveLength(1)
        expect(queued[0]?.payload).toEqual({
            period: '3',
            notes: 'Restored Q1 notes',
            scrollY: 180,
        })
    })

    it('updates textarea immediately on restore before delayed pre-restore backup finishes and preserves newer user edits', async () => {
        useAuthStore.getState().setSessionFromAuthResponse(mockAuthResponse)

        const ownerWorkspace: WorkspaceResponse = {
            id: '55555555-5555-5555-5555-555555555556',
            name: 'Delayed Backup Workspace',
            dashboardId: 'sales-analytics',
            clientSlug: 'delayed-backup-ws',
            currentServerVersion: 4,
            schemaVersion: 1,
            role: 'OWNER',
            createdAt: '2026-12-01T12:00:00',
            updatedAt: '2026-12-02T12:00:00',
        }

        const v1Snapshot = {
            id: 'snap-delayed-v1',
            workspaceId: ownerWorkspace.id,
            serverVersion: 1,
            schemaVersion: 1,
            snapshotJson: {
                period: '3',
                notes: 'Restored Q1 notes',
                scrollY: 180,
            },
            reason: 'manual',
            createdByUserId: mockUser.id,
            deviceSessionId: mockAuthResponse.sessionId,
            createdAt: '2026-12-01T09:00:00',
        }

        const v4Snapshot = {
            id: 'snap-delayed-v4',
            workspaceId: ownerWorkspace.id,
            serverVersion: 4,
            schemaVersion: 1,
            snapshotJson: {
                period: '12',
                notes: 'Latest Q4 notes',
                scrollY: 320,
            },
            reason: 'manual',
            createdByUserId: mockUser.id,
            deviceSessionId: mockAuthResponse.sessionId,
            createdAt: '2026-12-02T09:00:00',
        }

        let resolveBackupRequest: ((res: Response) => void) | null = null
        let backupRequestCount = 0

        fetchMock.mockImplementation((input, init) => {
            const url = String(input)
            if (url.includes('/snapshots') && init?.method === 'POST') {
                backupRequestCount += 1
                return new Promise<Response>((resolve) => {
                    resolveBackupRequest = resolve
                })
            }
            if (url.includes('/snapshots')) {
                return Promise.resolve(
                    jsonResponse({
                        content: [v4Snapshot, v1Snapshot],
                        page: 0,
                        size: 20,
                        totalElements: 2,
                        totalPages: 1,
                    })
                )
            }
            if (url.includes(ownerWorkspace.id)) {
                return Promise.resolve(jsonResponse(ownerWorkspace))
            }
            return Promise.resolve(jsonResponse({}, 404))
        })

        renderTestApp([`/workspace/${ownerWorkspace.id}`])

        await waitFor(() => {
            expect(
                screen.getByDisplayValue('Latest Q4 notes')
            ).toBeInTheDocument()
        })

        const restoreButtons = screen.getAllByRole('button', {
            name: /^restore$/i,
        })
        expect(restoreButtons.length).toBeGreaterThanOrEqual(2)
        fireEvent.click(restoreButtons[1]!)

        // Restored notes appear immediately without waiting for the delayed POST /snapshots backup request
        await waitFor(() => {
            expect(
                screen.getByDisplayValue('Restored Q1 notes')
            ).toBeInTheDocument()
        })
        await waitFor(() => {
            expect(backupRequestCount).toBe(1)
        })
        expect(resolveBackupRequest).not.toBeNull()

        // User makes a newer edit while pre-restore backup POST is still in-flight
        fireEvent.change(screen.getByLabelText(/analyst notes/i), {
            target: { value: 'Newer edit during delayed backup' },
        })
        expect(
            screen.getByDisplayValue('Newer edit during delayed backup')
        ).toBeInTheDocument()

        // Complete the delayed backup request and verify newer user edit is NOT overwritten
        resolveBackupRequest!(
            jsonResponse(
                {
                    id: 'snap-delayed-backup-5',
                    workspaceId: ownerWorkspace.id,
                    serverVersion: 5,
                    schemaVersion: 1,
                    snapshotJson: {
                        period: '12',
                        notes: 'Latest Q4 notes',
                        scrollY: 320,
                    },
                    reason: 'pre-restore',
                    createdByUserId: mockUser.id,
                    deviceSessionId: mockAuthResponse.sessionId,
                    createdAt: '2026-12-02T12:00:00',
                },
                201
            )
        )

        await waitFor(() => {
            expect(
                useWorkspaceStateStore
                    .getState()
                    .snapshots.some(
                        (s) =>
                            s.id === 'snap-delayed-backup-5' &&
                            s.syncStatus === 'synced' &&
                            s.serverVersion === 5
                    )
            ).toBe(true)
        })

        expect(
            screen.getByDisplayValue('Newer edit during delayed backup')
        ).toBeInTheDocument()

        // Flush debounced edit and verify SYNC_STATE preserves the newer edit
        await waitFor(
            () => {
                const session =
                    useWorkspaceStateStore.getState().sessions[ownerWorkspace.id]
                expect(session?.notes).toBe('Newer edit during delayed backup')
                expect(session?.dirty).toBe(true)
            },
            { timeout: 2000 }
        )
    })

    it('saves snapshot locally in IndexedDB and marks pending sync when network fails', async () => {
        useAuthStore.getState().setSessionFromAuthResponse(mockAuthResponse)

        const ownerWorkspace: WorkspaceResponse = {
            id: '66666666-6666-6666-6666-666666666666',
            name: 'Resilient Workspace',
            dashboardId: 'sales-analytics',
            clientSlug: 'resilient-ws',
            currentServerVersion: 1,
            schemaVersion: 1,
            role: 'OWNER',
            createdAt: '2026-12-01T12:00:00',
            updatedAt: '2026-12-02T12:00:00',
        }

        fetchMock.mockImplementation(async (input, init) => {
            const url = String(input)
            if (url.includes('/snapshots') && init?.method === 'POST') {
                throw new TypeError('Network offline')
            }
            if (url.includes('/snapshots')) {
                return jsonResponse({
                    content: [],
                    page: 0,
                    size: 20,
                    totalElements: 0,
                    totalPages: 0,
                })
            }
            if (url.includes(ownerWorkspace.id)) {
                return jsonResponse(ownerWorkspace)
            }
            return jsonResponse({}, 404)
        })

        renderTestApp([`/workspace/${ownerWorkspace.id}`])

        await waitFor(() => {
            expect(screen.getByText('Resilient Workspace')).toBeInTheDocument()
        })

        fireEvent.change(screen.getByLabelText(/analyst notes/i), {
            target: { value: 'Critical analysis saved offline' },
        })
        fireEvent.click(
            screen.getAllByRole('button', { name: /save snapshot/i })[0]!
        )

        await waitFor(() => {
            expect(screen.getByText(/pending sync/i)).toBeInTheDocument()
        })

        expect(
            screen.getByRole('button', { name: /retry sync/i })
        ).toBeInTheDocument()
        const snapshots = useWorkspaceStateStore.getState().snapshots
        expect(snapshots).toHaveLength(1)
        expect(snapshots[0]?.notes).toBe('Critical analysis saved offline')
        expect(snapshots[0]?.syncStatus).toBe('pending')
    })

    it('enforces 100-character clientSlug validation in Dashboard Create and WorkspacePage Edit modals', async () => {
        useAuthStore.getState().setSessionFromAuthResponse(mockAuthResponse)
        const slug101 = 'x'.repeat(101)
        const slug100 = 'y'.repeat(100)

        const ownerWorkspace: WorkspaceResponse = {
            id: '88888888-8888-8888-8888-888888888888',
            name: 'Slug Validation Workspace',
            dashboardId: 'sales-analytics',
            clientSlug: 'initial-slug',
            currentServerVersion: 1,
            schemaVersion: 1,
            role: 'OWNER',
            createdAt: '2026-12-01T12:00:00',
            updatedAt: '2026-12-02T12:00:00',
        }

        fetchMock.mockImplementation(async (input) => {
            const url = String(input)
            if (url.includes('/snapshots')) {
                return jsonResponse({
                    content: [],
                    page: 0,
                    size: 20,
                    totalElements: 0,
                    totalPages: 0,
                })
            }
            if (url.includes(ownerWorkspace.id)) {
                return jsonResponse(ownerWorkspace)
            }
            if (url.includes('/v1/workspaces')) {
                return jsonResponse({
                    content: [ownerWorkspace],
                    page: 0,
                    size: 12,
                    totalElements: 1,
                    totalPages: 1,
                })
            }
            return jsonResponse({}, 404)
        })

        const view = renderTestApp(['/'])

        await waitFor(() => {
            expect(
                screen.getByRole('button', { name: /new workspace/i })
            ).toBeInTheDocument()
        })

        // Check Create modal maxLength=100 & >100 error
        fireEvent.click(screen.getByRole('button', { name: /new workspace/i }))
        const createSlugInput = screen.getByLabelText(/client slug/i)
        expect(createSlugInput).toHaveAttribute('maxlength', '100')

        fireEvent.change(
            screen.getByPlaceholderText(/e\.g\. annual sales report/i),
            { target: { value: 'New Board' } }
        )
        fireEvent.change(createSlugInput, { target: { value: slug101 } })
        fireEvent.click(
            screen.getByRole('button', { name: /^create workspace$/i })
        )

        expect(
            screen.getByText(/client slug must not exceed 100 characters/i)
        ).toBeInTheDocument()

        view.unmount()

        // Check WorkspacePage Edit modal maxLength=100 & >100 error
        renderTestApp([`/workspace/${ownerWorkspace.id}`])
        await waitFor(() => {
            expect(
                screen.getByRole('button', { name: /^edit$/i })
            ).toBeInTheDocument()
        })

        fireEvent.click(screen.getByRole('button', { name: /^edit$/i }))
        const editSlugInput = screen.getByLabelText(/client slug/i)
        expect(editSlugInput).toHaveAttribute('maxlength', '100')

        fireEvent.change(editSlugInput, { target: { value: slug101 } })
        fireEvent.click(
            screen.getByRole('button', { name: /save changes/i })
        )
        expect(
            screen.getByText(/client slug must not exceed 100 characters/i)
        ).toBeInTheDocument()

        // Boundary 100 chars allowed
        fireEvent.change(editSlugInput, { target: { value: slug100 } })
        expect((editSlugInput as HTMLInputElement).value).toHaveLength(100)
    })

    it('deletes workspace from WorkspacePage without leaving orphaned sessions, snapshots, or pending sync counts on Dashboard', async () => {
        useAuthStore.getState().setSessionFromAuthResponse(mockAuthResponse)

        const targetWorkspace: WorkspaceResponse = {
            id: '99999999-9999-9999-9999-999999999999',
            name: 'Delete Cleanup Workspace',
            dashboardId: 'sales-analytics',
            clientSlug: 'delete-cleanup',
            currentServerVersion: 2,
            schemaVersion: 1,
            role: 'OWNER',
            createdAt: '2026-12-01T12:00:00',
            updatedAt: '2026-12-02T12:00:00',
        }

        let deletedOnServer = false
        fetchMock.mockImplementation(async (input, init) => {
            const url = String(input)
            if (url.includes('/snapshots')) {
                return jsonResponse({
                    content: [
                        {
                            id: 'snap-del-1',
                            workspaceId: targetWorkspace.id,
                            serverVersion: 2,
                            schemaVersion: 1,
                            snapshotJson: {
                                period: '6',
                                notes: 'Saved note in deleted ws',
                                scrollY: 0,
                            },
                            reason: 'manual',
                            createdByUserId: mockUser.id,
                            deviceSessionId: mockAuthResponse.sessionId,
                            createdAt: '2026-12-02T11:00:00',
                        },
                    ],
                    page: 0,
                    size: 20,
                    totalElements: 1,
                    totalPages: 1,
                })
            }
            if (
                url.endsWith(`/v1/workspaces/${targetWorkspace.id}`) &&
                init?.method === 'DELETE'
            ) {
                deletedOnServer = true
                return new Response(null, { status: 204 })
            }
            if (url.endsWith(`/v1/workspaces/${targetWorkspace.id}`)) {
                return deletedOnServer
                    ? jsonResponse({}, 404)
                    : jsonResponse(targetWorkspace)
            }
            if (url.includes('/v1/workspaces')) {
                const list = deletedOnServer ? [] : [targetWorkspace]
                return jsonResponse({
                    content: list,
                    page: 0,
                    size: 12,
                    totalElements: list.length,
                    totalPages: list.length > 0 ? 1 : 0,
                })
            }
            return jsonResponse({}, 404)
        })

        renderTestApp([`/workspace/${targetWorkspace.id}`])

        await waitFor(() => {
            expect(
                screen.getByText('Delete Cleanup Workspace')
            ).toBeInTheDocument()
        })

        // Create pending debounced notes before clicking Delete so unmount flush guard is exercised
        fireEvent.change(screen.getByLabelText(/analyst notes/i), {
            target: { value: 'Pending notes before delete' },
        })

        fireEvent.click(screen.getByRole('button', { name: /^delete$/i }))
        fireEvent.click(
            screen.getByRole('button', { name: /delete workspace/i })
        )

        await waitFor(() => {
            expect(
                screen.getByRole('heading', { name: /dashboard overview/i })
            ).toBeInTheDocument()
        })

        expect(
            screen.queryByText('Delete Cleanup Workspace')
        ).not.toBeInTheDocument()
        expect(
            useWorkspaceStateStore.getState().sessions[targetWorkspace.id]
        ).toBeUndefined()
        expect(useWorkspaceStateStore.getState().snapshots).toHaveLength(0)
        expect(useSyncQueueStore.getState().items).toHaveLength(0)
    })

    it('refreshes clean WorkspacePage notes from cross-device updates and paginates snapshots & recovery events with error/retry states', async () => {
        useAuthStore.getState().setSessionFromAuthResponse(mockAuthResponse)

        const collabWorkspace: WorkspaceResponse = {
            id: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
            name: 'Cross-Device & Recovery Workspace',
            dashboardId: 'sales-analytics',
            clientSlug: 'cross-device-ws',
            currentServerVersion: 4,
            schemaVersion: 1,
            role: 'OWNER',
            createdAt: '2026-12-01T10:00:00',
            updatedAt: '2026-12-02T12:00:00',
        }

        // Seed clean cached session at v2 (before Device B pushed v4)
        useWorkspaceStore.setState({
            workspaces: [
                {
                    id: collabWorkspace.id,
                    name: collabWorkspace.name,
                    description: 'Cached v2 workspace',
                    dashboardId: collabWorkspace.dashboardId,
                    clientSlug: collabWorkspace.clientSlug,
                    currentServerVersion: 2,
                    schemaVersion: 1,
                    role: 'OWNER',
                    updatedAt: '2026-12-01T10:00:00',
                    isDemo: false,
                    syncStatus: 'synced',
                },
            ],
        })
        useWorkspaceStateStore.setState({
            sessions: {
                [collabWorkspace.id]: {
                    period: '3',
                    notes: 'Device A cached v2 notes',
                    scrollY: 0,
                    lastSaved: '2026-12-01T10:00:00',
                    baseServerVersion: 2,
                    localRevision: 2,
                    dirty: false,
                },
            },
        })

        let recoveryAttempts = 0
        let resolveFirstRecovery!: (res: Response) => void

        fetchMock.mockImplementation(async (input) => {
            const url = String(input)
            if (url.includes('/recovery-events')) {
                if (url.includes('page=1')) {
                    return jsonResponse({
                        content: [
                            {
                                id: 'evt-1',
                                workspaceId: collabWorkspace.id,
                                actorUserId: mockUser.id,
                                deviceSessionId: mockAuthResponse.sessionId,
                                eventType: 'SYNC_CONFLICT',
                                sourceSnapshotId: null,
                                targetSnapshotId: 'snap-v3',
                                detailsJson: {
                                    baseServerVersion: 1,
                                    serverVersion: 2,
                                    localRevision: 2,
                                },
                                createdAt: '2026-12-01T11:00:00',
                            },
                        ],
                        page: 1,
                        size: 10,
                        totalElements: 2,
                        totalPages: 2,
                    })
                }
                recoveryAttempts += 1
                if (recoveryAttempts === 1) {
                    return new Promise<Response>((resolve) => {
                        resolveFirstRecovery = resolve
                    })
                }
                return jsonResponse({
                    content: [
                        {
                            id: 'evt-2',
                            workspaceId: collabWorkspace.id,
                            actorUserId: mockUser.id,
                            deviceSessionId: mockAuthResponse.sessionId,
                            eventType: 'SYNC_SUCCESS',
                            sourceSnapshotId: 'snap-v3',
                            targetSnapshotId: 'snap-v4',
                            detailsJson: {
                                baseServerVersion: 3,
                                resultingServerVersion: 4,
                                localRevision: 3,
                            },
                            createdAt: '2026-12-02T12:00:00',
                        },
                    ],
                    page: 0,
                    size: 10,
                    totalElements: 2,
                    totalPages: 2,
                })
            }
            if (url.includes('/snapshots?page=1')) {
                return jsonResponse({
                    content: [
                        {
                            id: 'snap-v3',
                            workspaceId: collabWorkspace.id,
                            serverVersion: 3,
                            schemaVersion: 1,
                            snapshotJson: {
                                period: '6',
                                notes: 'Page 1 historical v3 notes',
                                scrollY: 80,
                            },
                            reason: 'manual',
                            createdByUserId: mockUser.id,
                            deviceSessionId: 'device-b',
                            createdAt: '2026-12-01T15:00:00',
                        },
                    ],
                    page: 1,
                    size: 20,
                    totalElements: 2,
                    totalPages: 2,
                })
            }
            if (url.includes('/snapshots/version/3')) {
                throw new TypeError('Network offline')
            }
            if (url.includes('/snapshots/version/4')) {
                return jsonResponse({
                    id: 'snap-v4',
                    workspaceId: collabWorkspace.id,
                    serverVersion: 4,
                    schemaVersion: 1,
                    snapshotJson: {
                        period: '12',
                        notes: 'Device B updated v4 notes',
                        scrollY: 260,
                    },
                    reason: 'sync',
                    createdByUserId: mockUser.id,
                    deviceSessionId: 'device-b',
                    createdAt: '2026-12-02T12:00:00',
                })
            }
            if (url.includes('/snapshots')) {
                return jsonResponse({
                    content: [
                        {
                            id: 'snap-v4',
                            workspaceId: collabWorkspace.id,
                            serverVersion: 4,
                            schemaVersion: 1,
                            snapshotJson: {
                                period: '12',
                                notes: 'Device B updated v4 notes',
                                scrollY: 260,
                            },
                            reason: 'sync',
                            createdByUserId: mockUser.id,
                            deviceSessionId: 'device-b',
                            createdAt: '2026-12-02T12:00:00',
                        },
                    ],
                    page: 0,
                    size: 20,
                    totalElements: 2,
                    totalPages: 2,
                })
            }
            if (url.includes('/conflicts')) {
                return jsonResponse({
                    content: [],
                    page: 0,
                    size: 20,
                    totalElements: 0,
                    totalPages: 0,
                })
            }
            if (url.endsWith(`/v1/workspaces/${collabWorkspace.id}`)) {
                return jsonResponse(collabWorkspace)
            }
            return jsonResponse({}, 404)
        })

        renderTestApp([`/workspace/${collabWorkspace.id}`])

        // 1. Clean local session (v2) refreshes to Device B's v4 notes & period
        await waitFor(() => {
            expect(
                screen.getByDisplayValue('Device B updated v4 notes')
            ).toBeInTheDocument()
        })
        expect(
            (screen.getByLabelText(/analytics period/i) as HTMLSelectElement)
                .value
        ).toBe('12')

        // 2. Recovery events initial loading state -> error state -> Retry -> populated list
        expect(
            screen.getByText(/loading recovery event history/i)
        ).toBeInTheDocument()

        resolveFirstRecovery(
            jsonResponse(
                { message: 'Temporary recovery history outage' },
                500
            )
        )

        await waitFor(() => {
            expect(
                screen.getByText(/temporary recovery history outage/i)
            ).toBeInTheDocument()
        })

        fireEvent.click(screen.getByRole('button', { name: /^retry$/i }))
        await waitFor(() => {
            expect(screen.getByText('Sync Completed')).toBeInTheDocument()
        })
        expect(
            screen.getByText(/base v3 → server v4 · revision #3/i)
        ).toBeInTheDocument()

        // 3. Recovery event pagination ("Load More Events")
        fireEvent.click(
            screen.getByRole('button', { name: /load more events/i })
        )
        await waitFor(() => {
            expect(screen.getByText('Sync Conflict')).toBeInTheDocument()
        })
        expect(
            screen.getByText(/showing 2 of 2 recovery events/i)
        ).toBeInTheDocument()

        // 4. Snapshot pagination ("Load More Snapshots") preserves v4 and appends v3
        fireEvent.click(
            screen.getByRole('button', { name: /load more snapshots/i })
        )
        await waitFor(() => {
            expect(
                screen.getByText('Page 1 historical v3 notes')
            ).toBeInTheDocument()
        })
        expect(screen.getAllByText('Device B updated v4 notes').length).toBeGreaterThanOrEqual(1)

        // 5. Version lookup distinguishes Live server vs Cached (Offline fallback)
        const versionInput = screen.getByLabelText(/lookup snapshot version/i)
        fireEvent.change(versionInput, { target: { value: '4' } })
        fireEvent.click(screen.getByRole('button', { name: /^find$/i }))
        await waitFor(() => {
            expect(screen.getByText('Live server')).toBeInTheDocument()
        })
        fireEvent.click(
            screen.getByRole('button', { name: /close snapshot details/i })
        )

        fireEvent.change(versionInput, { target: { value: '3' } })
        fireEvent.click(screen.getByRole('button', { name: /^find$/i }))
        await waitFor(() => {
            expect(
                screen.getByText('Cached (Offline fallback)')
            ).toBeInTheDocument()
        })
    })

    it('renders empty state for Recovery Event History when workspace has no recovery events', async () => {
        useAuthStore.getState().setSessionFromAuthResponse(mockAuthResponse)

        const emptyEventsWorkspace: WorkspaceResponse = {
            id: 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',
            name: 'Empty Events Workspace',
            dashboardId: 'sales-analytics',
            clientSlug: 'empty-events',
            currentServerVersion: 1,
            schemaVersion: 1,
            role: 'OWNER',
            createdAt: '2026-12-01T10:00:00',
            updatedAt: '2026-12-01T10:00:00',
        }

        fetchMock.mockImplementation(async (input) => {
            const url = String(input)
            if (url.includes('/recovery-events')) {
                return jsonResponse({
                    content: [],
                    page: 0,
                    size: 10,
                    totalElements: 0,
                    totalPages: 0,
                })
            }
            if (url.includes('/snapshots')) {
                return jsonResponse({
                    content: [],
                    page: 0,
                    size: 20,
                    totalElements: 0,
                    totalPages: 0,
                })
            }
            if (url.includes('/conflicts')) {
                return jsonResponse({
                    content: [],
                    page: 0,
                    size: 20,
                    totalElements: 0,
                    totalPages: 0,
                })
            }
            if (url.endsWith(`/v1/workspaces/${emptyEventsWorkspace.id}`)) {
                return jsonResponse(emptyEventsWorkspace)
            }
            return jsonResponse({}, 404)
        })

        renderTestApp([`/workspace/${emptyEventsWorkspace.id}`])

        await waitFor(() => {
            expect(
                screen.getByText(/no recovery events recorded yet/i)
            ).toBeInTheDocument()
        })
    })

    it('displays API error alerts on duplicate email registration (409) and invalid login credentials (401)', async () => {
        fetchMock.mockImplementation(async (input) => {
            const url = String(input)
            if (url.endsWith('/v1/auth/register')) {
                return jsonResponse(
                    { message: 'An account with this email already exists.' },
                    409
                )
            }
            if (url.endsWith('/v1/auth/login')) {
                return jsonResponse(
                    { message: 'Invalid email or password.' },
                    401
                )
            }
            return jsonResponse({}, 404)
        })

        renderTestApp(['/register'])

        fireEvent.change(screen.getByLabelText(/display name/i), {
            target: { value: 'Alex Morgan' },
        })
        fireEvent.change(screen.getByLabelText(/^email$/i), {
            target: { value: 'alex@flowback.dev' },
        })
        fireEvent.change(screen.getByLabelText(/^password$/i), {
            target: { value: 'StrongPass123!' },
        })
        fireEvent.click(
            screen.getByRole('button', { name: /create account/i })
        )

        await waitFor(() => {
            expect(screen.getByRole('alert')).toHaveTextContent(
                /an account with this email already exists/i
            )
        })
        expect(screen.getByRole('heading', { name: /create account/i })).toBeInTheDocument()

        fireEvent.click(screen.getByRole('link', { name: /^sign in$/i }))

        await waitFor(() => {
            expect(
                screen.getByRole('heading', { name: /^sign in$/i })
            ).toBeInTheDocument()
        })

        fireEvent.change(screen.getByLabelText(/^email$/i), {
            target: { value: 'alex@flowback.dev' },
        })
        fireEvent.change(screen.getByLabelText(/^password$/i), {
            target: { value: 'WrongPass999!' },
        })
        fireEvent.click(screen.getByRole('button', { name: /sign in/i }))

        await waitFor(() => {
            expect(screen.getByRole('alert')).toHaveTextContent(
                /invalid email or password/i
            )
        })
    })

    it('supports workspace metadata editing, pending snapshot Retry Sync, and version lookup modal in WorkspacePage', async () => {
        useAuthStore.getState().setSessionFromAuthResponse(mockAuthResponse)

        let workspaceState: WorkspaceResponse = {
            id: 'cccccccc-cccc-cccc-cccc-cccccccccccc',
            name: 'Regression Ops Board',
            dashboardId: 'sales-analytics',
            clientSlug: 'ops-board',
            currentServerVersion: 2,
            schemaVersion: 1,
            role: 'OWNER',
            createdAt: '2026-12-01T10:00:00',
            updatedAt: '2026-12-01T10:00:00',
        }

        const v2Snapshot = {
            id: 'snap-v2-lookup',
            workspaceId: workspaceState.id,
            serverVersion: 2,
            schemaVersion: 1,
            snapshotJson: {
                period: '14',
                notes: 'Historical v2 baseline notes',
                scrollY: 75,
            },
            reason: 'manual',
            createdByUserId: mockUser.id,
            deviceSessionId: mockAuthResponse.sessionId,
            createdAt: '2026-12-01T10:30:00',
        }

        let failSnapshotPost = true
        const serverSnapshots = [v2Snapshot]

        fetchMock.mockImplementation(async (input, init) => {
            const url = String(input)
            if (url.includes('/recovery-events')) {
                return jsonResponse({
                    content: [],
                    page: 0,
                    size: 10,
                    totalElements: 0,
                    totalPages: 0,
                })
            }
            if (url.includes('/conflicts')) {
                return jsonResponse({
                    content: [],
                    page: 0,
                    size: 20,
                    totalElements: 0,
                    totalPages: 0,
                })
            }
            if (url.includes('/snapshots/versions/2')) {
                return jsonResponse(v2Snapshot)
            }
            if (url.includes('/snapshots') && init?.method === 'POST') {
                if (failSnapshotPost) {
                    throw new TypeError('Temporary network interruption')
                }
                const body = JSON.parse(String(init.body)) as {
                    id: string
                    snapshotJson: {
                        period: string
                        notes: string
                        scrollY: number
                    }
                    reason?: string
                }
                const created = {
                    id: body.id,
                    workspaceId: workspaceState.id,
                    serverVersion: 3,
                    schemaVersion: 1,
                    snapshotJson: body.snapshotJson,
                    reason: body.reason ?? 'manual',
                    createdByUserId: mockUser.id,
                    deviceSessionId: mockAuthResponse.sessionId,
                    createdAt: '2026-12-01T11:00:00',
                }
                serverSnapshots.unshift(created)
                workspaceState = { ...workspaceState, currentServerVersion: 3 }
                return jsonResponse(created, 201)
            }
            if (url.includes('/snapshots')) {
                return jsonResponse({
                    content: serverSnapshots,
                    page: 0,
                    size: 20,
                    totalElements: serverSnapshots.length,
                    totalPages: 1,
                })
            }
            if (
                url.endsWith(`/v1/workspaces/${workspaceState.id}`) &&
                init?.method === 'PUT'
            ) {
                const body = JSON.parse(String(init.body)) as {
                    name: string
                    clientSlug?: string
                }
                workspaceState = {
                    ...workspaceState,
                    name: body.name,
                    clientSlug: body.clientSlug ?? workspaceState.clientSlug,
                    updatedAt: '2026-12-01T11:05:00',
                }
                return jsonResponse(workspaceState)
            }
            if (url.endsWith(`/v1/workspaces/${workspaceState.id}`)) {
                return jsonResponse(workspaceState)
            }
            return jsonResponse({}, 404)
        })

        renderTestApp([`/workspace/${workspaceState.id}`])

        await waitFor(() => {
            expect(screen.getByText('Regression Ops Board')).toBeInTheDocument()
        })

        // 1. Edit workspace metadata via Edit modal
        fireEvent.click(screen.getByRole('button', { name: /^edit$/i }))
        fireEvent.change(screen.getByLabelText(/workspace name/i), {
            target: { value: 'Regression Ops Updated' },
        })
        fireEvent.change(screen.getByLabelText(/client slug/i), {
            target: { value: 'ops-board-v2' },
        })
        fireEvent.click(screen.getByRole('button', { name: /save changes/i }))

        await waitFor(() => {
            expect(
                screen.getByText('Regression Ops Updated')
            ).toBeInTheDocument()
        })

        // 2. Save manual snapshot offline, then retry sync once server returns
        fireEvent.change(screen.getByLabelText(/analyst notes/i), {
            target: { value: 'Offline manual snapshot awaiting retry' },
        })
        fireEvent.click(
            screen.getAllByRole('button', { name: /save snapshot/i })[0]!
        )

        await waitFor(() => {
            expect(
                screen.getByRole('button', { name: /retry sync/i })
            ).toBeInTheDocument()
        })

        failSnapshotPost = false
        fireEvent.click(screen.getByRole('button', { name: /retry sync/i }))

        await waitFor(() => {
            expect(
                screen.getByText(/synced snapshot v3 to server/i)
            ).toBeInTheDocument()
        })
        expect(
            screen.queryByRole('button', { name: /retry sync/i })
        ).not.toBeInTheDocument()

        // 3. Look up historical snapshot v2 via Recovery Timeline Find input
        fireEvent.change(
            screen.getByLabelText(/lookup snapshot version/i),
            { target: { value: '2' } }
        )
        fireEvent.click(screen.getByRole('button', { name: /^find$/i }))

        await waitFor(() => {
            expect(screen.getByText(/snapshot details/i)).toBeInTheDocument()
            expect(
                screen.getAllByText('Historical v2 baseline notes').length
            ).toBeGreaterThanOrEqual(1)
        })
    })
})

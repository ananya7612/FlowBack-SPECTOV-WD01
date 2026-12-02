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
import { resetApiClientForTests } from '../api/client'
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
            recoveryCount: 0,
            isLoadingSnapshots: false,
            snapshotSyncError: null,
        })

        useStorageStatusStore
            .getState()
            .resetKeyForTests(WORKSPACES_STORAGE_KEY, true)
        useStorageStatusStore
            .getState()
            .resetKeyForTests(STATE_ENGINE_STORAGE_KEY, true)
    })

    afterEach(() => {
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
})

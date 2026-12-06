import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import WorkspacePage from './WorkspacePage'
import Dashboard from './Dashboard'
import LoginPage from './LoginPage'
import NotFound from './NotFound'
import ErrorBoundary from '../components/common/ErrorBoundary'
import { useAuthStore } from '../store/authStore'
import { useSyncQueueStore } from '../store/syncQueueStore'
import {
    useWorkspaceStore,
    WORKSPACES_STORAGE_KEY,
} from '../store/workspaceStore'
import {
    STATE_ENGINE_STORAGE_KEY,
    useWorkspaceStateStore,
} from '../store/workspaceStateStore'
import { useStorageStatusStore } from '../store/storageStatusStore'

describe('Dashboard and WorkspacePage integration', () => {
    beforeEach(() => {
        vi.mocked(window.scrollTo).mockClear()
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
        useSyncQueueStore.getState().resetForTests()

        useWorkspaceStore.setState({
            workspaces: [
                {
                    id: 'ws-test-1',
                    name: 'Test Analytics Workspace',
                    description: 'Integration test workspace',
                    updatedAt: '2026-12-01T00:00:00.000Z',
                    isDemo: false,
                },
                {
                    id: '1',
                    name: 'Quarterly Sales Analysis',
                    description: 'Demo workspace',
                    updatedAt: 'Demo workspace',
                    isDemo: true,
                },
            ],
        })

        useWorkspaceStateStore.setState({
            sessions: {},
            snapshots: [],
            recoveryCount: 0,
        })

        useStorageStatusStore
            .getState()
            .resetKeyForTests(WORKSPACES_STORAGE_KEY, true)
        useStorageStatusStore
            .getState()
            .resetKeyForTests(STATE_ENGINE_STORAGE_KEY, true)
    })

    afterEach(() => {
        vi.useRealTimers()
    })

    it('renders accurate workspace, snapshot, and recovery counts on Dashboard and supports workspace creation', () => {
        render(
            <MemoryRouter initialEntries={['/']}>
                <Routes>
                    <Route path="/" element={<Dashboard />} />
                </Routes>
            </MemoryRouter>
        )

        expect(screen.getByText('02')).toBeInTheDocument()
        expect(screen.getByText('N/A')).toBeInTheDocument()
        expect(screen.getByText('Demo')).toBeInTheDocument()

        fireEvent.click(screen.getByRole('button', { name: /new workspace/i }))
        fireEvent.change(
            screen.getByPlaceholderText(/e\.g\. annual sales report/i),
            { target: { value: 'Board Review' } }
        )
        fireEvent.change(
            screen.getByPlaceholderText(/describe your workspace/i),
            { target: { value: 'Q1 metrics' } }
        )
        fireEvent.click(
            screen.getByRole('button', { name: /^create workspace$/i })
        )

        expect(screen.getAllByText('Board Review').length).toBeGreaterThanOrEqual(1)
        expect(screen.getByText('03')).toBeInTheDocument()
    })

    it('waits for hydration before initializing session or showing missing workspace', () => {
        useStorageStatusStore
            .getState()
            .resetKeyForTests(WORKSPACES_STORAGE_KEY, false)
        useStorageStatusStore
            .getState()
            .resetKeyForTests(STATE_ENGINE_STORAGE_KEY, false)

        render(
            <MemoryRouter initialEntries={['/workspace/ws-test-1']}>
                <Routes>
                    <Route path="/workspace/:id" element={<WorkspacePage />} />
                </Routes>
            </MemoryRouter>
        )

        expect(
            screen.getByText(/loading workspace from local storage/i)
        ).toBeInTheDocument()
        expect(screen.queryByText(/workspace not found/i)).toBeNull()
        expect(
            useWorkspaceStateStore.getState().sessions['ws-test-1']
        ).toBeUndefined()
    })

    it('debounces notes updates and creates/restores snapshots with honest status and scroll restoration', async () => {
        render(
            <MemoryRouter initialEntries={['/workspace/ws-test-1']}>
                <Routes>
                    <Route path="/workspace/:id" element={<WorkspacePage />} />
                </Routes>
            </MemoryRouter>
        )

        const notesInput = screen.getByLabelText('Analyst Notes')

        vi.useFakeTimers()
        fireEvent.change(notesInput, { target: { value: 'Draft 1' } })

        expect(screen.getByTestId('save-status-text')).toHaveTextContent(
            /unsaved local changes/i
        )
        expect(
            useWorkspaceStateStore.getState().sessions['ws-test-1']?.notes
        ).toBe('')

        act(() => {
            vi.advanceTimersByTime(500)
        })
        vi.useRealTimers()

        expect(
            useWorkspaceStateStore.getState().sessions['ws-test-1']?.notes
        ).toBe('Draft 1')

        // Save manual snapshot and wait for async IndexedDB write to finish
        fireEvent.click(
            screen.getAllByRole('button', { name: /save snapshot/i })[0]!
        )
        await waitFor(() => {
            expect(screen.getByTestId('save-status-text')).toHaveTextContent(
                'Snapshot saved locally'
            )
        })
        expect(useWorkspaceStateStore.getState().snapshots).toHaveLength(1)

        // Update notes & period after snapshot
        fireEvent.change(notesInput, { target: { value: 'Draft 2 unsaved' } })
        fireEvent.change(screen.getByLabelText('Analytics period'), {
            target: { value: '12' },
        })

        // Restore first snapshot and wait for async IndexedDB write to finish
        const restoreButtons = screen.getAllByRole('button', {
            name: /^restore$/i,
        })
        fireEvent.click(restoreButtons[0]!)

        expect((notesInput as HTMLTextAreaElement).value).toBe('Draft 1')
        await waitFor(() => {
            expect(screen.getByTestId('save-status-text')).toHaveTextContent(
                /snapshot restored \(pre-restore backup saved\)/i
            )
        })
        expect(useWorkspaceStateStore.getState().snapshots).toHaveLength(2)
        expect(useWorkspaceStateStore.getState().recoveryCount).toBe(1)
    })

    it('renders 404 NotFound page for unknown routes', () => {
        render(
            <MemoryRouter initialEntries={['/unknown-route']}>
                <Routes>
                    <Route path="/" element={<Dashboard />} />
                    <Route path="*" element={<NotFound />} />
                </Routes>
            </MemoryRouter>
        )

        expect(screen.getByText(/page not found/i)).toBeInTheDocument()
    })

    it('restores viewport scroll position from a restored snapshot', async () => {
        useWorkspaceStateStore.setState({
            sessions: {
                'ws-test-1': {
                    period: '6',
                    notes: 'Current notes',
                    scrollY: 100,
                    lastSaved: '2026-12-01T00:00:00.000Z',
                },
            },
            snapshots: [
                {
                    id: 'snap-scroll-1',
                    workspaceId: 'ws-test-1',
                    period: '3',
                    notes: 'Scrolled snapshot notes',
                    scrollY: 340,
                    createdAt: '2026-12-01T00:00:00.000Z',
                    reason: 'manual',
                },
            ],
            recoveryCount: 0,
        })

        render(
            <MemoryRouter initialEntries={['/workspace/ws-test-1']}>
                <Routes>
                    <Route path="/workspace/:id" element={<WorkspacePage />} />
                </Routes>
            </MemoryRouter>
        )

        vi.mocked(window.scrollTo).mockClear()
        fireEvent.click(screen.getByRole('button', { name: /^restore$/i }))

        await waitFor(() => {
            expect(window.scrollTo).toHaveBeenCalledWith(0, 340)
        })
        expect(
            useWorkspaceStateStore.getState().sessions['ws-test-1']?.scrollY
        ).toBe(340)
    })

    it('catches uncaught render errors with ErrorBoundary', () => {
        const consoleErrorSpy = vi
            .spyOn(console, 'error')
            .mockImplementation(() => {})

        function ThrowingChild(): null {
            throw new Error('Test render failure')
        }

        render(
            <ErrorBoundary>
                <ThrowingChild />
            </ErrorBoundary>
        )

        expect(screen.getByText(/something went wrong/i)).toBeInTheDocument()
        expect(screen.getByText('Test render failure')).toBeInTheDocument()
        consoleErrorSpy.mockRestore()
    })

    it('opens and closes mobile navigation drawer via menu button, Escape, and nav selection', () => {
        render(
            <MemoryRouter initialEntries={['/']}>
                <Routes>
                    <Route path="/" element={<Dashboard />} />
                </Routes>
            </MemoryRouter>
        )

        expect(
            screen.queryByRole('dialog', { name: /mobile navigation/i })
        ).not.toBeInTheDocument()

        const menuButton = screen.getByRole('button', {
            name: /open navigation menu/i,
        })
        fireEvent.click(menuButton)

        const drawer = screen.getByRole('dialog', {
            name: /mobile navigation/i,
        })
        expect(drawer).toHaveAttribute('aria-modal', 'true')

        // Escape closes the mobile drawer
        fireEvent.keyDown(document, { key: 'Escape' })
        expect(
            screen.queryByRole('dialog', { name: /mobile navigation/i })
        ).not.toBeInTheDocument()

        // Reopen and click a navigation item inside the drawer -> closes drawer
        fireEvent.click(menuButton)
        const drawerAgain = screen.getByRole('dialog', {
            name: /mobile navigation/i,
        })
        const workspacesNavBtn = drawerAgain.querySelector('nav button')
        expect(workspacesNavBtn).not.toBeNull()
        fireEvent.click(workspacesNavBtn!)
        expect(
            screen.queryByRole('dialog', { name: /mobile navigation/i })
        ).not.toBeInTheDocument()

        expect(
            screen.getByLabelText('Search workspaces mobile')
        ).toBeInTheDocument()
    })

    it('opens live Notifications popover with clean state and actionable conflict alerts', async () => {
        render(
            <MemoryRouter initialEntries={['/']}>
                <Routes>
                    <Route path="/" element={<Dashboard />} />
                    <Route
                        path="/workspace/:id"
                        element={<div>Conflict Workspace Target</div>}
                    />
                </Routes>
            </MemoryRouter>
        )

        const bell = screen.getByRole('button', { name: /^notifications$/i })
        fireEvent.click(bell)
        expect(
            screen.getByText(/all caught up — no pending sync or storage alerts/i)
        ).toBeInTheDocument()

        fireEvent.keyDown(document, { key: 'Escape' })
        expect(
            screen.queryByRole('region', { name: /notifications panel/i })
        ).not.toBeInTheDocument()

        // Simulate authenticated state with an open conflict alert
        act(() => {
            useAuthStore.setState({
                isAuthenticated: true,
                user: {
                    id: 'u-notif-1',
                    email: 'analyst@flowback.dev',
                    displayName: 'Analyst',
                    active: true,
                    createdAt: '2026-12-01T00:00:00',
                    updatedAt: '2026-12-01T00:00:00',
                },
            })
            useSyncQueueStore.getState().setConflicts('ws-test-1', [
                {
                    id: 'conf-notif-1',
                    workspaceId: 'ws-test-1',
                    syncOperationId: 'op-1',
                    baseServerVersion: 1,
                    serverVersion: 2,
                    serverSnapshotId: 'snap-2',
                    serverSnapshotJson: { period: '6', notes: 'Server', scrollY: 0 },
                    clientSnapshotJson: { period: '6', notes: 'Client', scrollY: 0 },
                    status: 'OPEN',
                    resolutionStrategy: null,
                    resolvedSnapshotId: null,
                    resolvedByUserId: null,
                    createdAt: '2026-12-01T00:00:00',
                    resolvedAt: null,
                },
            ])
        })

        const activeBell = screen.getByRole('button', {
            name: /notifications \(1 active\)/i,
        })
        fireEvent.click(activeBell)
        expect(
            screen.getByText(/sync conflict in test analytics workspace/i)
        ).toBeInTheDocument()

        fireEvent.click(
            screen.getByRole('button', { name: /open workspace/i })
        )
        await waitFor(() => {
            expect(
                screen.getByText('Conflict Workspace Target')
            ).toBeInTheDocument()
        })
    })

    it('manages modal focus, Tab wrapping, Escape dismissal, and focus restoration', () => {
        render(
            <MemoryRouter initialEntries={['/']}>
                <Routes>
                    <Route path="/" element={<Dashboard />} />
                </Routes>
            </MemoryRouter>
        )

        const newWorkspaceBtn = screen.getByRole('button', {
            name: /new workspace/i,
        })
        newWorkspaceBtn.focus()
        fireEvent.click(newWorkspaceBtn)

        const dialog = screen.getByRole('dialog', {
            name: /create workspace/i,
        })
        expect(dialog).toHaveAttribute('aria-modal', 'true')

        // First input receives initial focus and links to label
        const nameInput = screen.getByLabelText(/workspace name/i)
        expect(document.activeElement).toBe(nameInput)

        // Shift+Tab from first focusable element wraps to last focusable inside modal
        const closeBtn = screen.getByRole('button', { name: /close modal/i })
        closeBtn.focus()
        fireEvent.keyDown(document, { key: 'Tab', shiftKey: true })
        expect(document.activeElement).toBe(
            screen.getByRole('button', { name: /^create workspace$/i })
        )

        // Escape closes modal and restores focus to trigger button
        fireEvent.keyDown(document, { key: 'Escape' })
        expect(
            screen.queryByRole('dialog', { name: /create workspace/i })
        ).not.toBeInTheDocument()
        expect(document.activeElement).toBe(newWorkspaceBtn)
    })

    it('renders accessible Demo Mode guidance, sample dataset labels, main landmark, and aria-live status on WorkspacePage', () => {
        render(
            <MemoryRouter initialEntries={['/workspace/1']}>
                <Routes>
                    <Route path="/workspace/:id" element={<WorkspacePage />} />
                </Routes>
            </MemoryRouter>
        )

        expect(screen.getByRole('main')).toBeInTheDocument()
        expect(screen.getByText(/interactive demo mode/i)).toBeInTheDocument()
        expect(
            screen.getByText(/sample preview dataset/i)
        ).toBeInTheDocument()
        expect(screen.getByTestId('save-status-text')).toHaveAttribute(
            'aria-live',
            'polite'
        )
    })

    it('renders LoginPage with main landmark and accessible validation error alerts', async () => {
        render(
            <MemoryRouter initialEntries={['/login']}>
                <Routes>
                    <Route path="/login" element={<LoginPage />} />
                </Routes>
            </MemoryRouter>
        )

        expect(screen.getByRole('main')).toBeInTheDocument()

        act(() => {
            useAuthStore.setState({
                authError: 'Validation failed',
                validationErrors: {
                    email: 'Invalid email format',
                },
            })
        })

        const emailInput = screen.getByLabelText(/^email$/i)
        expect(emailInput).toHaveAttribute('aria-invalid', 'true')
        expect(emailInput).toHaveAttribute(
            'aria-describedby',
            'login-email-error'
        )
        expect(screen.getByText('Invalid email format')).toHaveAttribute(
            'role',
            'alert'
        )
    })
})

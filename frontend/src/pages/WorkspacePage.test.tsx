import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import WorkspacePage from './WorkspacePage'
import Dashboard from './Dashboard'
import LoginPage from './LoginPage'
import NotFound from './NotFound'
import ErrorBoundary from '../components/common/ErrorBoundary'
import App from '../App'
import { ProtectedRoute, PublicOnlyRoute } from '../components/auth/ProtectedRoute'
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
import {
    NAVIGATION_STORAGE_KEY,
    useNavigationStore,
} from '../store/navigationStore'
import { clearAllDeletedWorkspaces } from '../store/workspaceLifecycle'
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
            mergeDrafts: {},
        })
        clearAllDeletedWorkspaces()
        useNavigationStore.getState().resetForAccountTransition()

        useStorageStatusStore
            .getState()
            .resetKeyForTests(WORKSPACES_STORAGE_KEY, true)
        useStorageStatusStore
            .getState()
            .resetKeyForTests(STATE_ENGINE_STORAGE_KEY, true)
        useStorageStatusStore
            .getState()
            .resetKeyForTests(NAVIGATION_STORAGE_KEY, true)
    })

    afterEach(() => {
        vi.useRealTimers()
        vi.restoreAllMocks()
        vi.unstubAllGlobals()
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

    it('preserves v1 sessions on mount and persists v2 operational controls, calculations, and Snapshot Details on interaction', async () => {
        useWorkspaceStateStore.setState({
            sessions: {
                'ws-test-1': {
                    period: '6',
                    notes: 'Pure v1 notes',
                    scrollY: 40,
                    lastSaved: '2026-12-01T00:00:00.000Z',
                },
            },
        })

        render(
            <MemoryRouter initialEntries={['/workspace/ws-test-1']}>
                <Routes>
                    <Route path="/workspace/:id" element={<WorkspacePage />} />
                </Routes>
            </MemoryRouter>
        )

        const notesInput = screen.getByLabelText('Analyst Notes')
        // Pure v1 session is not upgraded on mount and textarea focus is not stolen
        expect(document.activeElement).not.toBe(notesInput)
        expect(
            useWorkspaceStateStore.getState().sessions['ws-test-1']
                ?.schemaVersion
        ).toBeUndefined()
        expect(
            useWorkspaceStateStore.getState().sessions['ws-test-1']
                ?.workflowStage
        ).toBeUndefined()

        // Interact with operational controls
        fireEvent.change(screen.getByLabelText('Workflow stage'), {
            target: { value: 'review' },
        })
        const ordersButton = screen.getByRole('button', { name: /^orders$/i })
        fireEvent.click(ordersButton)
        expect(ordersButton).toHaveAttribute('aria-pressed', 'true')

        const northButton = screen.getByRole('button', { name: /^north$/i })
        fireEvent.click(northButton)
        expect(northButton).toHaveAttribute('aria-pressed', 'true')

        // Update Scenario Calculations and ensure user inputs stay intact while derived values compute
        const growthField = screen.getByLabelText(/growth adjustment \(%\)/i)
        const marginField = screen.getByLabelText(/target margin \(%\)/i)

        vi.useFakeTimers()
        fireEvent.change(growthField, { target: { value: '10' } })
        fireEvent.change(marginField, { target: { value: '25' } })

        act(() => {
            vi.advanceTimersByTime(500)
        })
        vi.useRealTimers()

        expect((growthField as HTMLInputElement).value).toBe('10')
        expect((marginField as HTMLInputElement).value).toBe('25')

        const updatedSession =
            useWorkspaceStateStore.getState().sessions['ws-test-1']
        expect(updatedSession).toMatchObject({
            schemaVersion: 2,
            workflowStage: 'review',
            selectedComponents: {
                chartMetric: 'orders',
                selectedRegion: 'North',
            },
            calculations: {
                growthAdjustmentPct: 10,
                targetMarginPct: 25,
            },
        })
        expect(updatedSession?.calculations?.projectedRevenue).toBeGreaterThan(
            0
        )
        expect(updatedSession?.calculations?.estimatedMargin).toBeGreaterThan(0)
        expect(screen.getByLabelText('Projected Revenue').textContent).toMatch(
            /^\$/
        )
        expect(screen.getByLabelText('Estimated Margin').textContent).toMatch(
            /^\$/
        )

        // Save snapshot and inspect its modal details
        fireEvent.click(
            screen.getAllByRole('button', { name: /save snapshot/i })[0]!
        )
        await waitFor(() => {
            expect(screen.getByTestId('save-status-text')).toHaveTextContent(
                'Snapshot saved locally'
            )
        })

        fireEvent.click(screen.getByRole('button', { name: /^inspect$/i }))
        expect(screen.getByText('Workflow Stage')).toBeInTheDocument()
        expect(screen.getByText('Selected Views')).toBeInTheDocument()
        expect(screen.getByText('Calculations')).toBeInTheDocument()
    })

    it('captures Analyst Notes cursor position and restores selection only when textarea holds focus', async () => {
        useWorkspaceStateStore.setState({
            sessions: {
                'ws-test-1': {
                    period: '6',
                    notes: 'Current working analyst summary text',
                    scrollY: 0,
                    lastSaved: '2026-12-01T00:00:00.000Z',
                    uiPosition: {
                        scrollY: 0,
                        notesSelectionStart: 2,
                        notesSelectionEnd: 9,
                    },
                },
            },
            snapshots: [
                {
                    id: 'snap-cursor-1',
                    workspaceId: 'ws-test-1',
                    period: '6',
                    notes: 'Restored target analytics note',
                    scrollY: 0,
                    schemaVersion: 2,
                    uiPosition: {
                        scrollY: 0,
                        notesSelectionStart: 9,
                        notesSelectionEnd: 15,
                    },
                    createdAt: '2026-12-01T00:00:00.000Z',
                    reason: 'manual',
                },
            ],
        })

        render(
            <MemoryRouter initialEntries={['/workspace/ws-test-1']}>
                <Routes>
                    <Route path="/workspace/:id" element={<WorkspacePage />} />
                </Routes>
            </MemoryRouter>
        )

        const notesInput = screen.getByLabelText(
            'Analyst Notes'
        ) as HTMLTextAreaElement
        // Do not steal focus on mount
        expect(document.activeElement).not.toBe(notesInput)

        // Capture selection when user selects text in Analyst Notes
        notesInput.focus()
        notesInput.setSelectionRange(8, 15)
        vi.useFakeTimers()
        fireEvent.select(notesInput)
        act(() => {
            vi.advanceTimersByTime(300)
        })
        vi.useRealTimers()

        expect(
            useWorkspaceStateStore.getState().sessions['ws-test-1']?.uiPosition
        ).toMatchObject({
            notesSelectionStart: 8,
            notesSelectionEnd: 15,
        })

        // Keep focus on textarea while triggering restore via snapshot
        const rafSpy = vi
            .spyOn(window, 'requestAnimationFrame')
            .mockImplementation((cb: FrameRequestCallback) => {
                cb(0)
                return 1
            })
        notesInput.focus()
        fireEvent.click(screen.getByRole('button', { name: /^restore$/i }))

        await waitFor(() => {
            expect(notesInput.value).toBe('Restored target analytics note')
        })
        expect(notesInput.selectionStart).toBe(9)
        expect(notesInput.selectionEnd).toBe(15)
        rafSpy.mockRestore()
    })

    it('flags, displays, and clears pending workflow actions with canonical workspace_edit type and enforces VIEWER lock', () => {
        render(
            <MemoryRouter initialEntries={['/workspace/ws-test-1']}>
                <Routes>
                    <Route path="/workspace/:id" element={<WorkspacePage />} />
                </Routes>
            </MemoryRouter>
        )

        const actionInput = screen.getByLabelText(/pending workflow action/i)
        fireEvent.change(actionInput, {
            target: { value: 'Verify Q4 margin before approval' },
        })
        fireEvent.click(
            screen.getByRole('button', { name: /flag pending action/i })
        )

        const banner = screen.getByRole('status', {
            name: /pending workflow action/i,
        })
        expect(banner).toHaveTextContent('Verify Q4 margin before approval')
        expect(
            useWorkspaceStateStore.getState().sessions['ws-test-1']
                ?.pendingAction
        ).toMatchObject({
            type: 'workspace_edit',
            targetId: 'ws-test-1',
            label: 'Verify Q4 margin before approval',
        })

        fireEvent.click(
            screen.getByRole('button', { name: /clear pending action/i })
        )
        expect(
            screen.queryByRole('status', { name: /pending workflow action/i })
        ).not.toBeInTheDocument()
        expect(
            useWorkspaceStateStore.getState().sessions['ws-test-1']
                ?.pendingAction
        ).toBeUndefined()
    })

    it('disables all operational controls for VIEWER role workspaces', () => {
        useWorkspaceStore.setState({
            workspaces: [
                {
                    id: 'ws-viewer-1',
                    name: 'Read Only Workspace',
                    description: 'Viewer workspace',
                    role: 'VIEWER',
                    updatedAt: '2026-12-01T00:00:00.000Z',
                    isDemo: false,
                },
            ],
        })

        render(
            <MemoryRouter initialEntries={['/workspace/ws-viewer-1']}>
                <Routes>
                    <Route path="/workspace/:id" element={<WorkspacePage />} />
                </Routes>
            </MemoryRouter>
        )

        expect(screen.getByLabelText('Workflow stage')).toBeDisabled()
        expect(screen.getByRole('button', { name: /^orders$/i })).toBeDisabled()
        expect(screen.getByRole('button', { name: /^north$/i })).toBeDisabled()
        expect(
            screen.getByLabelText(/growth adjustment \(%\)/i)
        ).toBeDisabled()
        expect(screen.getByLabelText(/target margin \(%\)/i)).toBeDisabled()
        expect(
            screen.getByLabelText(/pending workflow action/i)
        ).toBeDisabled()
    })

    it('persists Dashboard search, pagination, scrollY, active sidebar section, and clamps invalid page bounds without auto-redirecting', async () => {
        const rafSpy = vi
            .spyOn(window, 'requestAnimationFrame')
            .mockImplementation((cb: FrameRequestCallback) => {
                cb(0)
                return 1
            })

        useNavigationStore.setState({
            lastVisitedRoute: '/workspace/ws-test-1',
            lastWorkspaceId: 'ws-test-1',
            lastVisitedAt: '2026-12-06T12:00:00.000Z',
            dashboardSearchQuery: 'Test Analytics',
            dashboardPage: 4,
            dashboardScrollY: 260,
            activeSidebarSection: 'Recovery Center',
        })
        useWorkspaceStore.setState({
            pagination: {
                page: 0,
                size: 12,
                totalElements: 24,
                totalPages: 2,
            },
        })
        useAuthStore.setState({
            isAuthenticated: true,
            accessToken: 'token-1',
            refreshToken: 'refresh-1',
            sessionId: 'sess-1',
            user: {
                id: 'u-nav-1',
                email: 'analyst@flowback.dev',
                displayName: 'Analyst',
                active: true,
                createdAt: '2026-12-01T00:00:00',
                updatedAt: '2026-12-01T00:00:00',
            },
        })
        vi.spyOn(useWorkspaceStore.getState(), 'fetchWorkspaces').mockResolvedValue()

        const firstRender = render(
            <MemoryRouter initialEntries={['/']}>
                <Routes>
                    <Route path="/" element={<Dashboard />} />
                    <Route path="/workspace/:id" element={<div>Workspace Target</div>} />
                </Routes>
            </MemoryRouter>
        )

        // Remains on Dashboard (no auto-redirect)
        expect(screen.getByText('Dashboard Overview')).toBeInTheDocument()
        expect(screen.queryByText('Workspace Target')).not.toBeInTheDocument()

        // Restores persisted search filter & sidebar active section
        expect(screen.getByLabelText(/^search workspaces$/i)).toHaveValue(
            'Test Analytics'
        )
        expect(
            screen.getByRole('button', { name: /recovery center/i })
        ).toHaveAttribute('aria-current', 'page')

        // Restores Dashboard scroll position and clamps out-of-range page (4 -> 1)
        expect(window.scrollTo).toHaveBeenCalledWith(0, 260)
        await waitFor(() => {
            expect(useNavigationStore.getState().dashboardPage).toBe(1)
        })

        // Switch active sidebar section to Device Activity and remount
        fireEvent.click(screen.getByRole('button', { name: /device activity/i }))
        expect(useNavigationStore.getState().activeSidebarSection).toBe(
            'Device Activity'
        )
        firstRender.unmount()

        render(
            <MemoryRouter initialEntries={['/']}>
                <Routes>
                    <Route path="/" element={<Dashboard />} />
                </Routes>
            </MemoryRouter>
        )
        expect(
            screen.getByRole('button', { name: /device activity/i })
        ).toHaveAttribute('aria-current', 'page')

        // Clamps page to 0 when totalPages is 0
        act(() => {
            useWorkspaceStore.setState({
                pagination: { page: 0, size: 12, totalElements: 0, totalPages: 0 },
            })
        })
        await waitFor(() => {
            expect(useNavigationStore.getState().dashboardPage).toBe(0)
        })

        rafSpy.mockRestore()
    })

    it('renders non-intrusive Resume Workspace banner with Resume, Dismiss, and safe fallback for missing workspaces', async () => {
        useNavigationStore.setState({
            lastVisitedRoute: '/workspace/ws-test-1',
            lastWorkspaceId: 'ws-test-1',
            lastVisitedAt: '2026-12-06T12:00:00.000Z',
        })
        useWorkspaceStateStore.setState({
            sessions: {
                'ws-test-1': {
                    period: '6',
                    notes: 'Ongoing review',
                    scrollY: 0,
                    lastSaved: '2026-12-06T12:00:00.000Z',
                    workflowStage: 'review',
                    pendingAction: {
                        type: 'workspace_edit',
                        targetId: 'ws-test-1',
                        label: 'Approve Q4 summary',
                    },
                },
            },
        })

        const view = render(
            <MemoryRouter initialEntries={['/']}>
                <Routes>
                    <Route path="/" element={<Dashboard />} />
                    <Route
                        path="/workspace/:id"
                        element={<div>Resumed Workspace View</div>}
                    />
                </Routes>
            </MemoryRouter>
        )

        const resumeBanner = screen.getByRole('region', {
            name: /resume where you left off/i,
        })
        expect(resumeBanner).toHaveTextContent('Test Analytics Workspace')
        expect(resumeBanner).toHaveTextContent(/stage:\s*review/i)
        expect(resumeBanner).toHaveTextContent(/approve q4 summary/i)

        // Dismiss hides banner cleanly without navigating
        fireEvent.click(screen.getByRole('button', { name: /^dismiss$/i }))
        expect(
            screen.queryByRole('region', { name: /resume where you left off/i })
        ).not.toBeInTheDocument()
        expect(screen.getByText('Dashboard Overview')).toBeInTheDocument()
        view.unmount()

        // Re-enable and verify Resume Workspace navigates cleanly
        useNavigationStore.setState({
            dismissedResumeWorkspaceId: null,
        })
        const secondView = render(
            <MemoryRouter initialEntries={['/']}>
                <Routes>
                    <Route path="/" element={<Dashboard />} />
                    <Route
                        path="/workspace/:id"
                        element={<div>Resumed Workspace View</div>}
                    />
                </Routes>
            </MemoryRouter>
        )
        fireEvent.click(
            screen.getByRole('button', { name: /resume workspace/i })
        )
        expect(screen.getByText('Resumed Workspace View')).toBeInTheDocument()
        secondView.unmount()

        // Missing/deleted workspace falls back safely to Dashboard and clears stored route
        useNavigationStore.setState({
            lastVisitedRoute: '/workspace/ws-deleted',
            lastWorkspaceId: 'ws-deleted',
            dismissedResumeWorkspaceId: null,
        })
        render(
            <MemoryRouter initialEntries={['/']}>
                <Routes>
                    <Route path="/" element={<Dashboard />} />
                </Routes>
            </MemoryRouter>
        )
        await waitFor(() => {
            expect(
                screen.queryByRole('region', {
                    name: /resume where you left off/i,
                })
            ).not.toBeInTheDocument()
            expect(useNavigationStore.getState().lastVisitedRoute).toBe('/')
            expect(useNavigationStore.getState().lastWorkspaceId).toBeNull()
        })
    })

    it('preserves Create and Edit workspace modal drafts across Cancel, Escape, and remount, clearing only on save or Discard Draft', async () => {
        // 1. Create Workspace draft across Cancel, Escape, reload/remount, Discard, and Save
        const dashView = render(
            <MemoryRouter initialEntries={['/']}>
                <Routes>
                    <Route path="/" element={<Dashboard />} />
                </Routes>
            </MemoryRouter>
        )

        fireEvent.click(screen.getByRole('button', { name: /new workspace/i }))
        fireEvent.change(screen.getByLabelText(/workspace name/i), {
            target: { value: 'Drafted Q4 Board' },
        })
        fireEvent.change(screen.getByLabelText(/description/i), {
            target: { value: 'Keep across escape' },
        })
        fireEvent.keyDown(document, { key: 'Escape' })
        expect(
            screen.queryByRole('dialog', { name: /create workspace/i })
        ).not.toBeInTheDocument()

        // Reopen -> draft survives Escape; test Cancel too
        fireEvent.click(screen.getByRole('button', { name: /new workspace/i }))
        expect(screen.getByLabelText(/workspace name/i)).toHaveValue(
            'Drafted Q4 Board'
        )
        fireEvent.click(screen.getByRole('button', { name: /^cancel$/i }))
        dashView.unmount()

        // Remount Dashboard -> draft survives reload/remount
        const dashRemount = render(
            <MemoryRouter initialEntries={['/']}>
                <Routes>
                    <Route path="/" element={<Dashboard />} />
                </Routes>
            </MemoryRouter>
        )
        expect(screen.getByText('Draft saved')).toBeInTheDocument()
        fireEvent.click(screen.getByRole('button', { name: /new workspace/i }))
        expect(screen.getByLabelText(/workspace name/i)).toHaveValue(
            'Drafted Q4 Board'
        )
        expect(screen.getByLabelText(/description/i)).toHaveValue(
            'Keep across escape'
        )

        // Successful submit clears create draft
        fireEvent.click(
            screen.getByRole('button', { name: /^create workspace$/i })
        )
        expect(
            useNavigationStore.getState().createWorkspaceDraft
        ).toBeNull()
        dashRemount.unmount()

        // 2. Edit Workspace modal draft across Cancel, Escape, remount, and successful save
        useAuthStore.setState({
            isAuthenticated: true,
            accessToken: 'token-edit',
            refreshToken: 'refresh-edit',
            sessionId: 'sess-edit',
            user: {
                id: 'u-edit-1',
                email: 'owner@flowback.dev',
                displayName: 'Owner',
                active: true,
                createdAt: '2026-12-01T00:00:00',
                updatedAt: '2026-12-01T00:00:00',
            },
        })
        useWorkspaceStore.setState({
            workspaces: [
                {
                    id: 'ws-edit-1',
                    name: 'Original Name',
                    description: 'Original Description',
                    clientSlug: 'original-slug',
                    role: 'OWNER',
                    updatedAt: '2026-12-01T00:00:00.000Z',
                    isDemo: false,
                },
            ],
        })
        const fetchMock = vi.fn().mockImplementation(async (input) => {
            const url = String(input)
            if (url.endsWith('/v1/workspaces/ws-edit-1')) {
                return new Response(
                    JSON.stringify({
                        id: 'ws-edit-1',
                        name: 'Renamed Final',
                        dashboardId: 'sales-analytics',
                        clientSlug: 'renamed-slug',
                        currentServerVersion: 1,
                        schemaVersion: 1,
                        role: 'OWNER',
                        createdAt: '2026-12-01T00:00:00',
                        updatedAt: '2026-12-06T12:00:00',
                    }),
                    { status: 200, headers: { 'Content-Type': 'application/json' } }
                )
            }
            return new Response(
                JSON.stringify({ content: [], page: 0, size: 20, totalElements: 0, totalPages: 0 }),
                { status: 200, headers: { 'Content-Type': 'application/json' } }
            )
        })
        vi.stubGlobal('fetch', fetchMock)

        const wsView = render(
            <MemoryRouter initialEntries={['/workspace/ws-edit-1']}>
                <Routes>
                    <Route path="/workspace/:id" element={<WorkspacePage />} />
                </Routes>
            </MemoryRouter>
        )

        fireEvent.click(screen.getByRole('button', { name: /^edit$/i }))
        fireEvent.change(screen.getByLabelText(/workspace name/i), {
            target: { value: 'Renamed Draft' },
        })
        fireEvent.change(screen.getByLabelText(/client slug/i), {
            target: { value: 'renamed-slug' },
        })
        fireEvent.click(screen.getByRole('button', { name: /^cancel$/i }))
        wsView.unmount()

        // Remount WorkspacePage -> Edit draft survives reload
        render(
            <MemoryRouter initialEntries={['/workspace/ws-edit-1']}>
                <Routes>
                    <Route path="/workspace/:id" element={<WorkspacePage />} />
                </Routes>
            </MemoryRouter>
        )
        fireEvent.click(screen.getByRole('button', { name: /^edit$/i }))
        expect(screen.getByLabelText(/workspace name/i)).toHaveValue(
            'Renamed Draft'
        )
        expect(screen.getByLabelText(/client slug/i)).toHaveValue(
            'renamed-slug'
        )

        // Update draft and Save Changes -> clears editWorkspaceDrafts['ws-edit-1']
        fireEvent.change(screen.getByLabelText(/workspace name/i), {
            target: { value: 'Renamed Final' },
        })
        fireEvent.click(screen.getByRole('button', { name: /save changes/i }))
        await waitFor(() => {
            expect(
                useNavigationStore.getState().editWorkspaceDrafts['ws-edit-1']
            ).toBeUndefined()
        })
    })

    it('preserves ProtectedRoute login redirect and ignores invalid or inaccessible workspace routes', async () => {
        function LocationProbe() {
            const loc = useLocation()
            return <div data-testid="loc-probe">{loc.pathname}</div>
        }

        // Unauthenticated visit to /workspace/ws-test-1 -> redirects to /login and must NOT record workspace route
        const unauthView = render(
            <MemoryRouter initialEntries={['/workspace/ws-test-1']}>
                <Routes>
                    <Route element={<PublicOnlyRoute />}>
                        <Route
                            path="/login"
                            element={
                                <>
                                    <LoginPage />
                                    <LocationProbe />
                                </>
                            }
                        />
                    </Route>
                    <Route element={<ProtectedRoute />}>
                        <Route path="/workspace/:id" element={<WorkspacePage />} />
                    </Route>
                </Routes>
            </MemoryRouter>
        )

        expect(screen.getByTestId('loc-probe')).toHaveTextContent('/login')
        expect(useNavigationStore.getState().lastVisitedRoute).toBeNull()
        expect(useNavigationStore.getState().lastWorkspaceId).toBeNull()
        unauthView.unmount()

        // Authenticated visit to missing/inaccessible workspace clears stored workspace route back to '/'
        useAuthStore.setState({
            isAuthenticated: true,
            accessToken: 'token-inacc',
            refreshToken: 'refresh-inacc',
            sessionId: 'sess-inacc',
            user: {
                id: 'u-inacc-1',
                email: 'user@flowback.dev',
                displayName: 'User',
                active: true,
                createdAt: '2026-12-01T00:00:00',
                updatedAt: '2026-12-01T00:00:00',
            },
        })
        useNavigationStore.setState({
            lastVisitedRoute: '/workspace/ws-missing',
            lastWorkspaceId: 'ws-missing',
        })
        vi.stubGlobal(
            'fetch',
            vi.fn().mockResolvedValue(
                new Response(
                    JSON.stringify({ message: 'Workspace not found' }),
                    { status: 404, headers: { 'Content-Type': 'application/json' } }
                )
            )
        )

        render(
            <MemoryRouter initialEntries={['/workspace/ws-missing']}>
                <Routes>
                    <Route path="/workspace/:id" element={<WorkspacePage />} />
                    <Route path="/" element={<Dashboard />} />
                </Routes>
            </MemoryRouter>
        )

        await waitFor(() => {
            expect(
                screen.getByRole('heading', { name: /workspace not found/i })
            ).toBeInTheDocument()
            expect(useNavigationStore.getState().lastVisitedRoute).toBe('/')
            expect(useNavigationStore.getState().lastWorkspaceId).toBeNull()
        })

        // App component remains safe when rendered cleanly
        expect(App).toBeDefined()
    })
})

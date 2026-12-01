import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import WorkspacePage from './WorkspacePage'
import Dashboard from './Dashboard'
import NotFound from './NotFound'
import ErrorBoundary from '../components/common/ErrorBoundary'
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
})

import { describe, it, expect, beforeEach } from 'vitest'
import {
    flushPendingStorageOperations,
    resetDbConnectionForTests,
    resetStorageScopeForTests,
    runWithPersistenceSuppressed,
    setActiveStorageScope,
} from './indexedDbStorage'
import {
    NAVIGATION_STORAGE_KEY,
    parseValidWorkspaceRoute,
    resolveResumableWorkspace,
    useNavigationStore,
} from './navigationStore'
import { useStorageStatusStore } from './storageStatusStore'
import {
    clearAllDeletedWorkspaces,
    emitWorkspaceCatalogSynced,
    emitWorkspaceDeleted,
    markWorkspaceDeleted,
} from './workspaceLifecycle'
import type { Workspace } from './workspaceStore'

async function clearNavigationTestDb(): Promise<void> {
    if (typeof indexedDB === 'undefined') return
    resetDbConnectionForTests()
    await new Promise<void>((resolve) => {
        const req = indexedDB.deleteDatabase('flowback-storage')
        req.onsuccess = () => resolve()
        req.onerror = () => resolve()
        req.onblocked = () => resolve()
    })
}

const sampleWorkspaces: Workspace[] = [
    {
        id: 'ws-1',
        name: 'Primary Strategy',
        description: 'North metrics',
        updatedAt: '2026-12-06T10:00:00.000Z',
        isDemo: false,
    },
    {
        id: 'ws-2',
        name: 'Secondary Forecast',
        description: 'South metrics',
        updatedAt: '2026-12-06T11:00:00.000Z',
        isDemo: false,
    },
]

describe('navigationStore', () => {
    beforeEach(async () => {
        clearAllDeletedWorkspaces()
        useNavigationStore.getState().resetForAccountTransition()
        await clearNavigationTestDb()
        resetStorageScopeForTests()
        useStorageStatusStore
            .getState()
            .resetKeyForTests(NAVIGATION_STORAGE_KEY, true)
    })

    it('validates workspace routes and ignores auth or malformed routes', () => {
        expect(parseValidWorkspaceRoute('/')).toEqual({
            route: '/',
            workspaceId: null,
        })
        expect(parseValidWorkspaceRoute('/workspace/ws-1')).toEqual({
            route: '/workspace/ws-1',
            workspaceId: 'ws-1',
        })
        expect(parseValidWorkspaceRoute('/login')).toBeNull()
        expect(parseValidWorkspaceRoute('/register')).toBeNull()
        expect(parseValidWorkspaceRoute('/unknown')).toBeNull()
        expect(parseValidWorkspaceRoute('/workspace/undefined')).toBeNull()
        expect(parseValidWorkspaceRoute('/workspace/null')).toBeNull()
        expect(parseValidWorkspaceRoute('/workspace/')).toBeNull()

        const store = useNavigationStore.getState()
        store.recordRouteVisit('/workspace/ws-1')
        store.recordRouteVisit('/login')
        store.recordRouteVisit('/workspace/undefined')

        expect(useNavigationStore.getState().lastVisitedRoute).toBe(
            '/workspace/ws-1'
        )
        expect(useNavigationStore.getState().lastWorkspaceId).toBe('ws-1')
    })

    it('persists navigation, dashboard filters/scroll/page, sidebar section, and modal drafts across rehydrate', async () => {
        setActiveStorageScope('user', 'user-nav-1')
        const store = useNavigationStore.getState()
        store.recordRouteVisit('/workspace/ws-2')
        store.setDashboardSearchQuery('Forecast')
        store.setDashboardPage(3)
        store.setDashboardScrollY(420)
        store.setActiveSidebarSection('Recovery Center')
        store.setCreateWorkspaceDraft({
            name: 'Unfinished Q1',
            description: 'Pending metrics',
            clientSlug: 'unfinished-q1',
        })
        store.setEditWorkspaceDraft('ws-2', {
            name: 'Edited Forecast Draft',
            clientSlug: 'edited-forecast',
            description: 'Updated description',
        })

        await flushPendingStorageOperations()

        runWithPersistenceSuppressed(() => {
            useNavigationStore.getState().resetForAccountTransition()
        })
        expect(useNavigationStore.getState().lastVisitedRoute).toBeNull()
        expect(useNavigationStore.getState().dashboardSearchQuery).toBe('')
        expect(useNavigationStore.getState().createWorkspaceDraft).toBeNull()

        await useNavigationStore.persist.rehydrate()

        expect(useNavigationStore.getState()).toMatchObject({
            lastVisitedRoute: '/workspace/ws-2',
            lastWorkspaceId: 'ws-2',
            dashboardSearchQuery: 'Forecast',
            dashboardPage: 3,
            dashboardScrollY: 420,
            activeSidebarSection: 'Recovery Center',
            createWorkspaceDraft: {
                name: 'Unfinished Q1',
                description: 'Pending metrics',
                clientSlug: 'unfinished-q1',
            },
        })
        expect(
            useNavigationStore.getState().editWorkspaceDrafts['ws-2']
        ).toMatchObject({
            workspaceId: 'ws-2',
            name: 'Edited Forecast Draft',
            clientSlug: 'edited-forecast',
            description: 'Updated description',
        })
    })

    it('resolves resumable workspace safely and falls back to dashboard when deleted, dismissed, or inaccessible', () => {
        const store = useNavigationStore.getState()
        store.recordRouteVisit('/workspace/ws-1')
        store.setEditWorkspaceDraft('ws-1', {
            name: 'Draft 1',
            clientSlug: 'draft-1',
            description: 'Desc',
        })

        expect(
            resolveResumableWorkspace({
                lastVisitedRoute: '/workspace/ws-1',
                lastWorkspaceId: 'ws-1',
                lastVisitedAt: '2026-12-06T12:00:00.000Z',
                dismissedResumeWorkspaceId: null,
                workspaces: sampleWorkspaces,
            })
        ).toMatchObject({
            route: '/workspace/ws-1',
            workspace: { id: 'ws-1', name: 'Primary Strategy' },
        })

        // Dismissed hides resume banner
        store.dismissResumeBanner('ws-1')
        expect(
            resolveResumableWorkspace({
                lastVisitedRoute: useNavigationStore.getState().lastVisitedRoute,
                lastWorkspaceId: useNavigationStore.getState().lastWorkspaceId,
                lastVisitedAt: useNavigationStore.getState().lastVisitedAt,
                dismissedResumeWorkspaceId:
                    useNavigationStore.getState().dismissedResumeWorkspaceId,
                workspaces: sampleWorkspaces,
            })
        ).toBeNull()

        // Deleted workspace prunes lastVisitedRoute back to '/' and deletes edit draft
        markWorkspaceDeleted('ws-1')
        emitWorkspaceDeleted('ws-1')
        expect(useNavigationStore.getState().lastVisitedRoute).toBe('/')
        expect(useNavigationStore.getState().lastWorkspaceId).toBeNull()
        expect(
            useNavigationStore.getState().editWorkspaceDrafts['ws-1']
        ).toBeUndefined()

        // Orphaned workspace dropped from catalog falls back safely to '/'
        store.recordRouteVisit('/workspace/ws-2')
        store.setEditWorkspaceDraft('ws-2', {
            name: 'Draft 2',
            clientSlug: 'draft-2',
            description: 'Desc 2',
        })
        emitWorkspaceCatalogSynced(new Set(['ws-other']))
        expect(useNavigationStore.getState().lastVisitedRoute).toBe('/')
        expect(useNavigationStore.getState().lastWorkspaceId).toBeNull()
        expect(
            useNavigationStore.getState().editWorkspaceDrafts['ws-2']
        ).toBeUndefined()
    })
})

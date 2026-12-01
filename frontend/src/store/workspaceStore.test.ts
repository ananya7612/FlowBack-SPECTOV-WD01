import { describe, it, expect, beforeEach } from 'vitest'
import { openDB } from 'idb'
import {
    useWorkspaceStore,
    WORKSPACES_STORAGE_KEY,
} from './workspaceStore'
import { resetDbConnectionForTests } from './indexedDbStorage'
import { useStorageStatusStore } from './storageStatusStore'

describe('workspaceStore', () => {
    beforeEach(async () => {
        await new Promise((resolve) => setTimeout(resolve, 20))
        await resetDbConnectionForTests()
        const db = await openDB('flowback-storage', 1, {
            upgrade(database) {
                if (!database.objectStoreNames.contains('zustand')) {
                    database.createObjectStore('zustand')
                }
            },
        })
        await db.clear('zustand')
        db.close()

        useWorkspaceStore.setState({
            workspaces: [
                {
                    id: '1',
                    name: 'Quarterly Sales Analysis',
                    description: 'Sales performance and revenue trends',
                    updatedAt: 'Demo workspace',
                    isDemo: true,
                },
            ],
        })
        useStorageStatusStore
            .getState()
            .resetKeyForTests(WORKSPACES_STORAGE_KEY, true)
    })

    it('adds a new non-demo workspace and persists it to IndexedDB', async () => {
        const id = useWorkspaceStore
            .getState()
            .addWorkspace('Q4 Forecast', 'Revenue projections')

        const workspaces = useWorkspaceStore.getState().workspaces
        expect(workspaces[0]).toMatchObject({
            id,
            name: 'Q4 Forecast',
            description: 'Revenue projections',
            isDemo: false,
        })
        expect(workspaces[0]?.updatedAt).toContain('T')

        await new Promise((resolve) => setTimeout(resolve, 30))

        const db = await openDB('flowback-storage', 1)
        const raw = await db.get('zustand', WORKSPACES_STORAGE_KEY)
        db.close()

        expect(typeof raw).toBe('string')
        const parsed = JSON.parse(raw as string) as {
            state: { workspaces: Array<{ id: string; name: string }> }
        }
        expect(parsed.state.workspaces.some((w) => w.id === id)).toBe(true)
    })

    it('preserves existing persisted workspaces during hydration without overwriting with demo data', async () => {
        const persistedPayload = JSON.stringify({
            state: {
                workspaces: [
                    {
                        id: 'persisted-ws-1',
                        name: 'Persisted User Workspace',
                        description: 'Stored prior to reload',
                        updatedAt: '2026-11-30T12:00:00.000Z',
                        isDemo: false,
                    },
                ],
            },
            version: 0,
        })

        const db = await openDB('flowback-storage', 1)
        await db.put('zustand', persistedPayload, WORKSPACES_STORAGE_KEY)
        db.close()

        useStorageStatusStore
            .getState()
            .resetKeyForTests(WORKSPACES_STORAGE_KEY, false)
        await useWorkspaceStore.persist.rehydrate()

        const state = useWorkspaceStore.getState()
        const status =
            useStorageStatusStore.getState().byKey[WORKSPACES_STORAGE_KEY]
        expect(status?.hasHydrated).toBe(true)
        expect(state.workspaces).toHaveLength(1)
        expect(state.workspaces[0]?.id).toBe('persisted-ws-1')
        expect(state.workspaces[0]?.name).toBe('Persisted User Workspace')
    })
})

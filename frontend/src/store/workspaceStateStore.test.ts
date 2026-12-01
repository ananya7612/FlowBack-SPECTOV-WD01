import { describe, it, expect, beforeEach } from 'vitest'
import { openDB } from 'idb'
import {
    useWorkspaceStateStore,
    STATE_ENGINE_STORAGE_KEY,
} from './workspaceStateStore'
import { resetDbConnectionForTests } from './indexedDbStorage'
import { useStorageStatusStore } from './storageStatusStore'

describe('workspaceStateStore', () => {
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

        useWorkspaceStateStore.setState({
            sessions: {},
            snapshots: [],
            recoveryCount: 0,
        })
        useStorageStatusStore
            .getState()
            .resetKeyForTests(STATE_ENGINE_STORAGE_KEY, true)
    })

    it('updates session fields cleanly and normalizes invalid period or scrollY', () => {
        const { updateSession } = useWorkspaceStateStore.getState()

        updateSession('ws-1', {
            period: '12',
            notes: 'Initial observation',
            scrollY: 320,
        })

        let session = useWorkspaceStateStore.getState().sessions['ws-1']
        expect(session).toMatchObject({
            period: '12',
            notes: 'Initial observation',
            scrollY: 320,
        })
        expect(session?.lastSaved).toBeTruthy()

        updateSession('ws-1', {
            period: '999',
            scrollY: -50,
        })

        session = useWorkspaceStateStore.getState().sessions['ws-1']
        expect(session?.period).toBe('6')
        expect(session?.scrollY).toBe(0)
    })

    it('creates a manual snapshot and restores it with a pre-restore safety backup', () => {
        const store = useWorkspaceStateStore.getState()

        store.updateSession('ws-1', {
            period: '3',
            notes: 'Snapshot v1 notes',
            scrollY: 150,
        })
        const snap1 = store.createSnapshot('ws-1')
        expect(snap1).not.toBeNull()

        store.updateSession('ws-1', {
            period: '12',
            notes: 'Current unsaved draft before restore',
            scrollY: 480,
        })

        const result = useWorkspaceStateStore
            .getState()
            .restoreSnapshot(snap1!.id)

        expect(result.ok).toBe(true)
        expect(result.backupSnapshot).toBeDefined()
        expect(result.backupSnapshot?.reason).toBe('pre-restore')
        expect(result.backupSnapshot?.notes).toBe(
            'Current unsaved draft before restore'
        )
        expect(result.backupSnapshot?.scrollY).toBe(480)

        const state = useWorkspaceStateStore.getState()
        expect(state.sessions['ws-1']).toMatchObject({
            period: '3',
            notes: 'Snapshot v1 notes',
            scrollY: 150,
        })
        expect(state.snapshots).toHaveLength(2)
        expect(state.snapshots[0]?.reason).toBe('pre-restore')
        expect(state.recoveryCount).toBe(1)
    })

    it('handles missing snapshots gracefully without altering current session', () => {
        useWorkspaceStateStore.getState().updateSession('ws-1', {
            period: '6',
            notes: 'Keep me safe',
            scrollY: 100,
        })

        const result = useWorkspaceStateStore
            .getState()
            .restoreSnapshot('non-existent-id')

        expect(result.ok).toBe(false)
        expect(result.error).toBeTruthy()
        expect(useWorkspaceStateStore.getState().sessions['ws-1']?.notes).toBe(
            'Keep me safe'
        )
        expect(useWorkspaceStateStore.getState().recoveryCount).toBe(0)
    })

    it('rehydrates existing persisted sessions and snapshots from IndexedDB', async () => {
        const persisted = JSON.stringify({
            state: {
                sessions: {
                    'ws-persisted': {
                        period: '12',
                        notes: 'Recovered from IDB',
                        scrollY: 275,
                        lastSaved: '2026-11-30T10:00:00.000Z',
                    },
                },
                snapshots: [
                    {
                        id: 'snap-persisted-1',
                        workspaceId: 'ws-persisted',
                        period: '12',
                        notes: 'Old snapshot',
                        scrollY: 120,
                        createdAt: '2026-11-30T09:00:00.000Z',
                    },
                ],
                recoveryCount: 2,
            },
            version: 0,
        })

        const db = await openDB('flowback-storage', 1)
        await db.put('zustand', persisted, STATE_ENGINE_STORAGE_KEY)
        db.close()

        useStorageStatusStore
            .getState()
            .resetKeyForTests(STATE_ENGINE_STORAGE_KEY, false)
        await useWorkspaceStateStore.persist.rehydrate()

        const state = useWorkspaceStateStore.getState()
        const status =
            useStorageStatusStore.getState().byKey[STATE_ENGINE_STORAGE_KEY]
        expect(status?.hasHydrated).toBe(true)
        expect(state.sessions['ws-persisted']?.notes).toBe(
            'Recovered from IDB'
        )
        expect(state.sessions['ws-persisted']?.scrollY).toBe(275)
        expect(state.snapshots).toHaveLength(1)
        expect(state.recoveryCount).toBe(2)
    })
})

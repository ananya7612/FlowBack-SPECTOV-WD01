import { create } from 'zustand'
import { persist, createJSONStorage } from 'zustand/middleware'
import { indexedDbStorage } from './indexedDbStorage'
import { useStorageStatusStore } from './storageStatusStore'

export const VALID_PERIODS = ['3', '6', '12'] as const
export type AnalyticsPeriod = (typeof VALID_PERIODS)[number]

export function normalizePeriod(period: unknown): AnalyticsPeriod {
    if (period === '3' || period === '6' || period === '12') {
        return period
    }
    return '6'
}

export function normalizeScrollY(scrollY: unknown): number {
    if (typeof scrollY === 'number' && Number.isFinite(scrollY) && scrollY >= 0) {
        return Math.round(scrollY)
    }
    return 0
}

export type SnapshotReason = 'manual' | 'pre-restore'

export interface WorkspaceSnapshot {
    id: string
    workspaceId: string
    period: string
    notes: string
    scrollY: number
    createdAt: string
    reason?: SnapshotReason
}

export interface WorkspaceSession {
    period: string
    notes: string
    scrollY: number
    lastSaved: string | null
}

export interface RestoreSnapshotResult {
    ok: boolean
    snapshot?: WorkspaceSnapshot
    backupSnapshot?: WorkspaceSnapshot
    error?: string
}

export const STATE_ENGINE_STORAGE_KEY = 'flowback-state-engine'

const DEFAULT_SESSION: WorkspaceSession = {
    period: '6',
    notes: '',
    scrollY: 0,
    lastSaved: null,
}

interface WorkspaceState {
    sessions: Record<string, WorkspaceSession | undefined>
    snapshots: WorkspaceSnapshot[]
    recoveryCount: number

    ensureSession: (workspaceId: string) => void
    updateSession: (
        workspaceId: string,
        changes: Partial<WorkspaceSession>
    ) => void

    createSnapshot: (
        workspaceId: string,
        reason?: SnapshotReason
    ) => WorkspaceSnapshot | null
    restoreSnapshot: (snapshotId: string) => RestoreSnapshotResult
}

export const useWorkspaceStateStore = create<WorkspaceState>()(
    persist(
        (set, get) => ({
            sessions: {},
            snapshots: [],
            recoveryCount: 0,

            ensureSession: (workspaceId) => {
                if (!workspaceId) return
                if (get().sessions[workspaceId]) return

                set((state) => ({
                    sessions: {
                        ...state.sessions,
                        [workspaceId]: { ...DEFAULT_SESSION },
                    },
                }))
            },

            updateSession: (workspaceId, changes) => {
                if (!workspaceId) return

                set((state) => {
                    const existing = state.sessions[workspaceId] ?? DEFAULT_SESSION
                    const nextPeriod =
                        changes.period !== undefined
                            ? normalizePeriod(changes.period)
                            : normalizePeriod(existing.period)
                    const nextScrollY =
                        changes.scrollY !== undefined
                            ? normalizeScrollY(changes.scrollY)
                            : normalizeScrollY(existing.scrollY)
                    const nextNotes =
                        changes.notes !== undefined ? changes.notes : existing.notes

                    return {
                        sessions: {
                            ...state.sessions,
                            [workspaceId]: {
                                period: nextPeriod,
                                notes: nextNotes,
                                scrollY: nextScrollY,
                                lastSaved: new Date().toISOString(),
                            },
                        },
                    }
                })
            },

            createSnapshot: (workspaceId, reason = 'manual') => {
                if (!workspaceId) return null

                const session = get().sessions[workspaceId] ?? DEFAULT_SESSION

                const snapshot: WorkspaceSnapshot = {
                    id: crypto.randomUUID(),
                    workspaceId,
                    period: normalizePeriod(session.period),
                    notes: typeof session.notes === 'string' ? session.notes : '',
                    scrollY: normalizeScrollY(session.scrollY),
                    createdAt: new Date().toISOString(),
                    reason,
                }

                set((state) => ({
                    snapshots: [snapshot, ...state.snapshots],
                }))

                return snapshot
            },

            restoreSnapshot: (snapshotId) => {
                if (!snapshotId) {
                    return { ok: false, error: 'Snapshot identifier is missing.' }
                }

                const target = get().snapshots.find(
                    (item) => item.id === snapshotId
                )

                if (!target) {
                    return {
                        ok: false,
                        error: 'The selected snapshot could not be found.',
                    }
                }

                if (!target.workspaceId || typeof target.notes !== 'string') {
                    return {
                        ok: false,
                        error: 'The selected snapshot contains invalid session data.',
                    }
                }

                const existingSession = get().sessions[target.workspaceId]
                let backupSnapshot: WorkspaceSnapshot | undefined

                if (existingSession) {
                    backupSnapshot = {
                        id: crypto.randomUUID(),
                        workspaceId: target.workspaceId,
                        period: normalizePeriod(existingSession.period),
                        notes:
                            typeof existingSession.notes === 'string'
                                ? existingSession.notes
                                : '',
                        scrollY: normalizeScrollY(existingSession.scrollY),
                        createdAt: new Date().toISOString(),
                        reason: 'pre-restore',
                    }
                }

                const restoredPeriod = normalizePeriod(target.period)
                const restoredScrollY = normalizeScrollY(target.scrollY)
                const restoredNotes = target.notes

                set((state) => ({
                    sessions: {
                        ...state.sessions,
                        [target.workspaceId]: {
                            period: restoredPeriod,
                            notes: restoredNotes,
                            scrollY: restoredScrollY,
                            lastSaved: new Date().toISOString(),
                        },
                    },
                    snapshots: backupSnapshot
                        ? [backupSnapshot, ...state.snapshots]
                        : state.snapshots,
                    recoveryCount: state.recoveryCount + 1,
                }))

                return {
                    ok: true,
                    snapshot: {
                        ...target,
                        period: restoredPeriod,
                        scrollY: restoredScrollY,
                    },
                    backupSnapshot,
                }
            },
        }),
        {
            name: STATE_ENGINE_STORAGE_KEY,
            storage: createJSONStorage(() => indexedDbStorage),
            partialize: (state) => ({
                sessions: state.sessions,
                snapshots: state.snapshots,
                recoveryCount: state.recoveryCount,
            }),
            onRehydrateStorage: () => (_state, error) => {
                const message = error
                    ? error instanceof Error
                        ? error.message
                        : 'Failed to load workspace state from IndexedDB'
                    : null
                useStorageStatusStore
                    .getState()
                    .markHydrated(STATE_ENGINE_STORAGE_KEY, message)
            },
        }
    )
)

import { create } from 'zustand'
import { persist, createJSONStorage } from 'zustand/middleware'
import { indexedDbStorage } from './indexedDbStorage'
import { useStorageStatusStore } from './storageStatusStore'
import { snapshotsApi } from '../api/snapshots'
import { ApiError } from '../api/client'
import type { WorkspaceSnapshotResponse } from '../api/types'
import { useWorkspaceStore } from './workspaceStore'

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
export type SnapshotSyncStatus = 'synced' | 'local-only' | 'pending'

export interface WorkspaceSnapshot {
    id: string
    workspaceId: string
    period: string
    notes: string
    scrollY: number
    createdAt: string
    reason?: SnapshotReason
    serverVersion?: number
    schemaVersion?: number
    createdByUserId?: string
    deviceSessionId?: string | null
    syncStatus?: SnapshotSyncStatus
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

export interface RemoteSnapshotSaveResult {
    ok: boolean
    snapshot: WorkspaceSnapshot | null
    synced: boolean
    error?: string
}

export function mapSnapshotResponse(
    res: WorkspaceSnapshotResponse
): WorkspaceSnapshot {
    const payload = res.snapshotJson ?? {}
    return {
        id: res.id,
        workspaceId: res.workspaceId,
        period: normalizePeriod(payload.period),
        notes: typeof payload.notes === 'string' ? payload.notes : '',
        scrollY: normalizeScrollY(payload.scrollY),
        createdAt: res.createdAt,
        reason: res.reason === 'pre-restore' ? 'pre-restore' : 'manual',
        serverVersion: res.serverVersion,
        schemaVersion: res.schemaVersion,
        createdByUserId: res.createdByUserId,
        deviceSessionId: res.deviceSessionId,
        syncStatus: 'synced',
    }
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
    isLoadingSnapshots: boolean
    snapshotSyncError: string | null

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

    fetchSnapshotsRemote: (
        workspaceId: string,
        page?: number,
        size?: number
    ) => Promise<void>
    createSnapshotRemote: (
        workspaceId: string,
        reason?: SnapshotReason
    ) => Promise<RemoteSnapshotSaveResult>
    retryPendingSnapshotSync: (
        workspaceId: string,
        snapshotId: string
    ) => Promise<RemoteSnapshotSaveResult>
    fetchSnapshotByIdRemote: (
        workspaceId: string,
        snapshotId: string
    ) => Promise<WorkspaceSnapshot>
    fetchSnapshotByVersionRemote: (
        workspaceId: string,
        version: number
    ) => Promise<WorkspaceSnapshot>
    restoreSnapshotRemote: (
        workspaceId: string,
        snapshotId: string,
        options?: { syncPreRestoreBackup?: boolean }
    ) => Promise<RestoreSnapshotResult>
}

export const useWorkspaceStateStore = create<WorkspaceState>()(
    persist(
        (set, get) => ({
            sessions: {},
            snapshots: [],
            recoveryCount: 0,
            isLoadingSnapshots: false,
            snapshotSyncError: null,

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

            fetchSnapshotsRemote: async (workspaceId, page = 0, size = 20) => {
                if (!workspaceId) return
                set({ isLoadingSnapshots: true, snapshotSyncError: null })

                try {
                    const response = await snapshotsApi.list(
                        workspaceId,
                        page,
                        size
                    )
                    const remoteMapped = response.content.map(
                        mapSnapshotResponse
                    )
                    const remoteIds = new Set(remoteMapped.map((s) => s.id))

                    set((state) => {
                        const otherWorkspaceSnapshots = state.snapshots.filter(
                            (s) => s.workspaceId !== workspaceId
                        )
                        const localUnsynced = state.snapshots.filter(
                            (s) =>
                                s.workspaceId === workspaceId &&
                                s.syncStatus !== 'synced' &&
                                !remoteIds.has(s.id)
                        )

                        const mergedForWorkspace = [
                            ...localUnsynced,
                            ...remoteMapped,
                        ].sort((a, b) => {
                            const versionDiff =
                                (b.serverVersion ?? 0) - (a.serverVersion ?? 0)
                            if (versionDiff !== 0) return versionDiff
                            return Date.parse(b.createdAt) - Date.parse(a.createdAt)
                        })

                        const existingSession = state.sessions[workspaceId]
                        const latestRemote = remoteMapped[0]
                        const shouldHydrateSessionFromServer =
                            latestRemote &&
                            (!existingSession ||
                                (existingSession.lastSaved === null &&
                                    existingSession.notes === '' &&
                                    existingSession.scrollY === 0))

                        return {
                            snapshots: [
                                ...mergedForWorkspace,
                                ...otherWorkspaceSnapshots,
                            ],
                            sessions: shouldHydrateSessionFromServer
                                ? {
                                      ...state.sessions,
                                      [workspaceId]: {
                                          period: normalizePeriod(
                                              latestRemote.period
                                          ),
                                          notes: latestRemote.notes,
                                          scrollY: normalizeScrollY(
                                              latestRemote.scrollY
                                          ),
                                          lastSaved: latestRemote.createdAt,
                                      },
                                  }
                                : state.sessions,
                            isLoadingSnapshots: false,
                            snapshotSyncError: null,
                        }
                    })
                } catch (err) {
                    const message =
                        err instanceof Error
                            ? err.message
                            : 'Unable to load snapshots from server.'
                    set({
                        isLoadingSnapshots: false,
                        snapshotSyncError: message,
                    })
                }
            },

            createSnapshotRemote: async (workspaceId, reason = 'manual') => {
                if (!workspaceId) {
                    return {
                        ok: false,
                        snapshot: null,
                        synced: false,
                        error: 'Workspace identifier is missing.',
                    }
                }

                const session = get().sessions[workspaceId] ?? DEFAULT_SESSION
                const localSnapshot: WorkspaceSnapshot = {
                    id: crypto.randomUUID(),
                    workspaceId,
                    period: normalizePeriod(session.period),
                    notes: typeof session.notes === 'string' ? session.notes : '',
                    scrollY: normalizeScrollY(session.scrollY),
                    createdAt: new Date().toISOString(),
                    reason,
                    syncStatus: 'pending',
                }

                set((state) => ({
                    snapshots: [localSnapshot, ...state.snapshots],
                    snapshotSyncError: null,
                }))

                try {
                    const response = await snapshotsApi.create(workspaceId, {
                        id: localSnapshot.id,
                        snapshotJson: {
                            period: localSnapshot.period,
                            notes: localSnapshot.notes,
                            scrollY: localSnapshot.scrollY,
                        },
                        schemaVersion: 1,
                        reason,
                    })
                    const syncedSnapshot = mapSnapshotResponse(response)

                    set((state) => ({
                        snapshots: state.snapshots.map((item) =>
                            item.id === localSnapshot.id ? syncedSnapshot : item
                        ),
                        snapshotSyncError: null,
                    }))

                    useWorkspaceStore
                        .getState()
                        .setWorkspaceServerVersion(
                            workspaceId,
                            response.serverVersion,
                            response.createdAt
                        )

                    return {
                        ok: true,
                        snapshot: syncedSnapshot,
                        synced: true,
                    }
                } catch (err) {
                    const message =
                        err instanceof ApiError
                            ? err.message
                            : err instanceof Error
                              ? err.message
                              : 'Unable to sync snapshot to server.'
                    set({ snapshotSyncError: message })
                    return {
                        ok: true,
                        snapshot: localSnapshot,
                        synced: false,
                        error: message,
                    }
                }
            },

            retryPendingSnapshotSync: async (workspaceId, snapshotId) => {
                const target = get().snapshots.find(
                    (item) =>
                        item.id === snapshotId &&
                        item.workspaceId === workspaceId
                )
                if (!target) {
                    return {
                        ok: false,
                        snapshot: null,
                        synced: false,
                        error: 'Snapshot not found in local storage.',
                    }
                }

                try {
                    const response = await snapshotsApi.create(workspaceId, {
                        id: target.id,
                        snapshotJson: {
                            period: normalizePeriod(target.period),
                            notes: target.notes,
                            scrollY: normalizeScrollY(target.scrollY),
                        },
                        schemaVersion: target.schemaVersion ?? 1,
                        reason: target.reason ?? 'manual',
                    })
                    const syncedSnapshot = mapSnapshotResponse(response)

                    set((state) => ({
                        snapshots: state.snapshots.map((item) =>
                            item.id === target.id ? syncedSnapshot : item
                        ),
                        snapshotSyncError: null,
                    }))

                    useWorkspaceStore
                        .getState()
                        .setWorkspaceServerVersion(
                            workspaceId,
                            response.serverVersion,
                            response.createdAt
                        )

                    return {
                        ok: true,
                        snapshot: syncedSnapshot,
                        synced: true,
                    }
                } catch (err) {
                    const message =
                        err instanceof Error
                            ? err.message
                            : 'Snapshot sync retry failed.'
                    set({ snapshotSyncError: message })
                    return {
                        ok: false,
                        snapshot: target,
                        synced: false,
                        error: message,
                    }
                }
            },

            fetchSnapshotByIdRemote: async (workspaceId, snapshotId) => {
                const response = await snapshotsApi.getById(
                    workspaceId,
                    snapshotId
                )
                const mapped = mapSnapshotResponse(response)

                set((state) => {
                    const exists = state.snapshots.some(
                        (s) => s.id === mapped.id
                    )
                    return {
                        snapshots: exists
                            ? state.snapshots.map((s) =>
                                  s.id === mapped.id ? mapped : s
                              )
                            : [mapped, ...state.snapshots],
                    }
                })

                return mapped
            },

            fetchSnapshotByVersionRemote: async (workspaceId, version) => {
                const response = await snapshotsApi.getByVersion(
                    workspaceId,
                    version
                )
                const mapped = mapSnapshotResponse(response)

                set((state) => {
                    const exists = state.snapshots.some(
                        (s) => s.id === mapped.id
                    )
                    return {
                        snapshots: exists
                            ? state.snapshots.map((s) =>
                                  s.id === mapped.id ? mapped : s
                              )
                            : [mapped, ...state.snapshots],
                    }
                })

                return mapped
            },

            restoreSnapshotRemote: async (
                workspaceId,
                snapshotId,
                options = {}
            ) => {
                const result = get().restoreSnapshot(snapshotId)
                if (!result.ok) {
                    return result
                }

                if (options.syncPreRestoreBackup && result.backupSnapshot) {
                    const backup = result.backupSnapshot
                    try {
                        const response = await snapshotsApi.create(
                            workspaceId,
                            {
                                id: backup.id,
                                snapshotJson: {
                                    period: normalizePeriod(backup.period),
                                    notes: backup.notes,
                                    scrollY: normalizeScrollY(backup.scrollY),
                                },
                                schemaVersion: 1,
                                reason: 'pre-restore',
                            }
                        )
                        const syncedBackup = mapSnapshotResponse(response)
                        set((state) => ({
                            snapshots: state.snapshots.map((item) =>
                                item.id === backup.id ? syncedBackup : item
                            ),
                        }))
                        useWorkspaceStore
                            .getState()
                            .setWorkspaceServerVersion(
                                workspaceId,
                                response.serverVersion,
                                response.createdAt
                            )
                        return { ...result, backupSnapshot: syncedBackup }
                    } catch {
                        // Local pre-restore backup remains safely in IndexedDB
                    }
                }

                return result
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

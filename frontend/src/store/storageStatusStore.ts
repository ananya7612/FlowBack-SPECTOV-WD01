
import { create } from 'zustand'

export type PersistenceStatus = 'idle' | 'saving' | 'saved' | 'error'

interface KeyStorageStatus {
    hasHydrated: boolean
    writeStatus: PersistenceStatus
    error: string | null
    lastSavedAt: string | null
}

const DEFAULT_KEY_STATUS: KeyStorageStatus = {
    hasHydrated: false,
    writeStatus: 'idle',
    error: null,
    lastSavedAt: null,
}

interface StorageStatusState {
    byKey: Record<string, KeyStorageStatus | undefined>
    scopeEpoch: number

    beginScopeTransition: (epoch: number) => void
    markHydrated: (
        key: string,
        error?: string | null,
        scopeEpoch?: number
    ) => void
    markWriteStart: (key: string) => void
    markWriteSuccess: (key: string) => void
    markError: (key: string, message: string) => void
    resetKeyForTests: (key: string, hasHydrated?: boolean) => void
}

function getKeyStatus(
    byKey: Record<string, KeyStorageStatus | undefined>,
    key: string
): KeyStorageStatus {
    return byKey[key] ?? DEFAULT_KEY_STATUS
}

export const useStorageStatusStore = create<StorageStatusState>((set) => ({
    byKey: {},
    scopeEpoch: 0,

    beginScopeTransition: (epoch) =>
        set(() => ({
            scopeEpoch: epoch,
            byKey: {},
        })),

    markHydrated: (key, error = null, scopeEpoch) =>
        set((state) => {
            if (
                scopeEpoch !== undefined &&
                scopeEpoch !== state.scopeEpoch
            ) {
                return state
            }

            const current = getKeyStatus(state.byKey, key)

            return {
                byKey: {
                    ...state.byKey,
                    [key]: {
                        ...current,
                        hasHydrated: true,
                        error: error ?? current.error,
                        writeStatus: error ? 'error' : current.writeStatus,
                    },
                },
            }
        }),

    markWriteStart: (key) =>
        set((state) => {
            const current = getKeyStatus(state.byKey, key)

            return {
                byKey: {
                    ...state.byKey,
                    [key]: {
                        ...current,
                        writeStatus: 'saving',
                        error: null,
                    },
                },
            }
        }),

    markWriteSuccess: (key) =>
        set((state) => {
            const current = getKeyStatus(state.byKey, key)

            return {
                byKey: {
                    ...state.byKey,
                    [key]: {
                        ...current,
                        writeStatus: 'saved',
                        error: null,
                        lastSavedAt: new Date().toISOString(),
                    },
                },
            }
        }),

    markError: (key, message) =>
        set((state) => {
            const current = getKeyStatus(state.byKey, key)

            return {
                byKey: {
                    ...state.byKey,
                    [key]: {
                        ...current,
                        writeStatus: 'error',
                        error: message,
                    },
                },
            }
        }),

    resetKeyForTests: (key, hasHydrated = true) =>
        set((state) => ({
            byKey: {
                ...state.byKey,
                [key]: {
                    hasHydrated,
                    writeStatus: 'idle',
                    error: null,
                    lastSavedAt: null,
                },
            },
        })),
}))

export function selectKeyStatus(
    state: StorageStatusState,
    key: string
): KeyStorageStatus {
    return state.byKey[key] ?? DEFAULT_KEY_STATUS
}

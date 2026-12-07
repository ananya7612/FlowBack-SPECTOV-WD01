
import { openDB, type IDBPDatabase } from 'idb'
import type { StateStorage } from 'zustand/middleware'
import { useStorageStatusStore } from './storageStatusStore'

const DB_NAME = 'flowback-storage'
const STORE_NAME = 'zustand'
const AUTH_STORAGE_KEY = 'flowback-auth'
const LEGACY_CLAIMED_OWNER_KEY = 'flowback-legacy-claimed-owner'

const SCOPED_LOGICAL_KEYS = new Set([
    'flowback-workspaces',
    'flowback-state-engine',
    'flowback-sync-queue',
    'flowback-navigation',
])

export type StorageScopeMode = 'guest' | 'user' | 'logged-out'

export interface StorageScope {
    mode: StorageScopeMode
    userId: string | null
    epoch: number
}

let dbPromise: Promise<IDBPDatabase> | null = null
let scopeInitialized = false

let activeScope: StorageScope = {
    mode: 'guest',
    userId: null,
    epoch: 0,
}

let suppressPersistWrites = false

const keyOperationQueues = new Map<string, Promise<unknown>>()
let legacyAdoptionInFlight: Promise<string | null> | null = null

function readInitialPersistedUserId(): string | null {
    if (typeof window === 'undefined') return null

    try {
        const raw = window.localStorage.getItem(AUTH_STORAGE_KEY)
        if (!raw) return null

        const parsed = JSON.parse(raw) as {
            accessToken?: unknown
            user?: { id?: unknown }
        }

        if (
            typeof parsed.accessToken === 'string' &&
            parsed.accessToken.length > 0 &&
            parsed.user &&
            typeof parsed.user.id === 'string' &&
            parsed.user.id.length > 0
        ) {
            return parsed.user.id
        }

        return null
    } catch {
        return null
    }
}

function ensureScopeInitialized(): StorageScope {
    if (!scopeInitialized) {
        scopeInitialized = true

        const persistedUserId = readInitialPersistedUserId()

        if (persistedUserId) {
            activeScope = {
                mode: 'user',
                userId: persistedUserId,
                epoch: activeScope.epoch,
            }
        }
    }

    return activeScope
}

function isScopeCurrent(scope: StorageScope): boolean {
    return ensureScopeInitialized().epoch === scope.epoch
}

export function getScopedStorageKey(
    logicalKey: string,
    userId: string
): string {
    return `${logicalKey}:user:${userId}`
}

function resolvePhysicalKey(
    logicalName: string,
    scope: StorageScope
): string | null {
    if (!SCOPED_LOGICAL_KEYS.has(logicalName)) {
        return logicalName
    }

    if (scope.mode === 'user' && scope.userId) {
        return getScopedStorageKey(logicalName, scope.userId)
    }

    if (scope.mode === 'logged-out') {
        return null
    }

    return `${logicalName}:guest`
}

export function setActiveStorageScope(
    mode: StorageScopeMode,
    userId: string | null = null
): StorageScope {
    scopeInitialized = true

    const validUserScope =
        mode === 'user' &&
        typeof userId === 'string' &&
        userId.length > 0

    activeScope = {
        mode:
            mode === 'user' && !validUserScope
                ? 'logged-out'
                : mode,
        userId: validUserScope ? userId : null,
        epoch: activeScope.epoch + 1,
    }

    useStorageStatusStore
        .getState()
        .beginScopeTransition(activeScope.epoch)

    return activeScope
}

export function getActiveStorageScope(): StorageScope {
    return ensureScopeInitialized()
}

export function runWithPersistenceSuppressed<T>(fn: () => T): T {
    const previous = suppressPersistWrites
    suppressPersistWrites = true

    try {
        return fn()
    } finally {
        suppressPersistWrites = previous
    }
}

export async function flushPendingStorageOperations(): Promise<void> {
    const pending = Array.from(keyOperationQueues.values())

    if (pending.length > 0) {
        await Promise.allSettled(pending)
    }
}

export function resetStorageScopeForTests(): void {
    scopeInitialized = false

    activeScope = {
        mode: 'guest',
        userId: null,
        epoch: activeScope.epoch + 1,
    }

    suppressPersistWrites = false
    keyOperationQueues.clear()
    legacyAdoptionInFlight = null
    useStorageStatusStore
        .getState()
        .beginScopeTransition(activeScope.epoch)
}

function parseJsonSafe<T>(raw: unknown): T | null {
    if (typeof raw !== 'string' || !raw) return null
    try {
        return JSON.parse(raw) as T
    } catch {
        return null
    }
}

function hasConclusiveLegacyOwnership(
    legacyStateRaw: unknown,
    userId: string
): boolean {
    const parsed = parseJsonSafe<{
        state?: {
            snapshots?: Array<{ createdByUserId?: unknown }>
        }
    }>(legacyStateRaw)

    const snapshots = parsed?.state?.snapshots
    if (!Array.isArray(snapshots) || snapshots.length === 0) {
        return false
    }

    let hasMatchingOwner = false
    for (const snapshot of snapshots) {
        if (
            typeof snapshot?.createdByUserId === 'string' &&
            snapshot.createdByUserId.length > 0
        ) {
            if (snapshot.createdByUserId !== userId) {
                return false
            }
            hasMatchingOwner = true
        }
    }

    return hasMatchingOwner
}

async function tryAdoptLegacyRecordsForUser(
    db: IDBPDatabase,
    userId: string
): Promise<string | null> {
    if (legacyAdoptionInFlight) {
        return legacyAdoptionInFlight
    }

    const adoptionPromise = (async () => {
        const claimedOwner = await db.get(STORE_NAME, LEGACY_CLAIMED_OWNER_KEY)
        if (typeof claimedOwner === 'string' && claimedOwner !== userId) {
            return null
        }

        const legacyStateRaw = await db.get(
            STORE_NAME,
            'flowback-state-engine'
        )
        if (!hasConclusiveLegacyOwnership(legacyStateRaw, userId)) {
            // Quarantine: leave legacy records untouched when ownership is missing or mixed
            return null
        }

        for (const logicalKey of SCOPED_LOGICAL_KEYS) {
            const scopedKey = getScopedStorageKey(logicalKey, userId)
            const alreadyScoped = await db.get(STORE_NAME, scopedKey)
            if (typeof alreadyScoped === 'string') {
                continue
            }
            const legacyRaw = await db.get(STORE_NAME, logicalKey)
            if (typeof legacyRaw === 'string') {
                // Non-destructive copy: never delete or overwrite original legacy keys
                await db.put(STORE_NAME, legacyRaw, scopedKey)
            }
        }

        if (typeof claimedOwner !== 'string') {
            await db.put(STORE_NAME, userId, LEGACY_CLAIMED_OWNER_KEY)
        }

        return userId
    })().finally(() => {
        if (legacyAdoptionInFlight === adoptionPromise) {
            legacyAdoptionInFlight = null
        }
    })

    legacyAdoptionInFlight = adoptionPromise
    return adoptionPromise
}

function enqueueKeyOperation<T>(
    physicalKey: string,
    operation: () => Promise<T>
): Promise<T> {
    const previous =
        keyOperationQueues.get(physicalKey) ?? Promise.resolve()

    const next = previous
        .catch(() => undefined)
        .then(operation)

    const tracked = next.finally(() => {
        if (keyOperationQueues.get(physicalKey) === tracked) {
            keyOperationQueues.delete(physicalKey)
        }
    })

    keyOperationQueues.set(physicalKey, tracked)

    return next
}

function getErrorMessage(error: unknown): string {
    if (error instanceof Error && error.message) {
        return error.message
    }

    return 'IndexedDB storage operation failed'
}

function isClosedConnectionError(error: unknown): boolean {
    return (
        error instanceof Error &&
        (
            error.name === 'InvalidStateError' ||
            error.message.toLowerCase().includes('closing')
        )
    )
}

async function getDb(): Promise<IDBPDatabase> {
    if (!dbPromise) {
        dbPromise = openDB(DB_NAME, 1, {
            upgrade(db) {
                if (!db.objectStoreNames.contains(STORE_NAME)) {
                    db.createObjectStore(STORE_NAME)
                }
            },

            terminated() {
                dbPromise = null
            },
        }).catch((error) => {
            dbPromise = null
            throw error
        })
    }

    return dbPromise
}

export async function resetDbConnectionForTests(): Promise<void> {
    await flushPendingStorageOperations()

    if (dbPromise) {
        try {
            const db = await dbPromise
            db.close()
        } catch {
            // Ignore failed connections during test reset.
        }

        dbPromise = null
    }
}

export const indexedDbStorage: StateStorage = {
    getItem: async (name) => {
        const capturedScope = {
            ...ensureScopeInitialized(),
        }

        const physicalKey = resolvePhysicalKey(
            name,
            capturedScope
        )

        if (!physicalKey) {
            return null
        }

        return enqueueKeyOperation(physicalKey, async () => {
            try {
                const db = await getDb()

                const value = await db.get(
                    STORE_NAME,
                    physicalKey
                )

                if (!isScopeCurrent(capturedScope)) {
                    return null
                }

                if (typeof value === 'string') {
                    return value
                }

                if (
                    capturedScope.mode === 'user' &&
                    capturedScope.userId &&
                    SCOPED_LOGICAL_KEYS.has(name)
                ) {
                    const adoptedOwner = await tryAdoptLegacyRecordsForUser(
                        db,
                        capturedScope.userId
                    )
                    if (!isScopeCurrent(capturedScope)) {
                        return null
                    }
                    if (adoptedOwner === capturedScope.userId) {
                        const adoptedValue = await db.get(
                            STORE_NAME,
                            physicalKey
                        )
                        if (!isScopeCurrent(capturedScope)) {
                            return null
                        }
                        return typeof adoptedValue === 'string'
                            ? adoptedValue
                            : null
                    }
                }

                return null
            } catch (error) {
                if (isClosedConnectionError(error)) {
                    dbPromise = null
                }

                const message = getErrorMessage(error)

                console.error(
                    `[indexedDbStorage] Failed to read "${name}":`,
                    error
                )

                if (isScopeCurrent(capturedScope)) {
                    useStorageStatusStore
                        .getState()
                        .markError(name, message)
                }

                return null
            }
        })
    },

    setItem: async (name, value) => {
        if (suppressPersistWrites) {
            return
        }

        const capturedScope = {
            ...ensureScopeInitialized(),
        }

        const physicalKey = resolvePhysicalKey(
            name,
            capturedScope
        )

        if (!physicalKey) {
            return
        }

        return enqueueKeyOperation(physicalKey, async () => {
            if (isScopeCurrent(capturedScope)) {
                useStorageStatusStore
                    .getState()
                    .markWriteStart(name)
            }

            try {
                const db = await getDb()

                // Always write to the physical key captured when
                // this operation was created.
                await db.put(
                    STORE_NAME,
                    value,
                    physicalKey
                )

                if (isScopeCurrent(capturedScope)) {
                    useStorageStatusStore
                        .getState()
                        .markWriteSuccess(name)
                }
            } catch (error) {
                if (isClosedConnectionError(error)) {
                    dbPromise = null
                }

                const message = getErrorMessage(error)

                console.error(
                    `[indexedDbStorage] Failed to write "${name}":`,
                    error
                )

                if (isScopeCurrent(capturedScope)) {
                    useStorageStatusStore
                        .getState()
                        .markError(name, message)
                }
            }
        })
    },

    removeItem: async (name) => {
        if (suppressPersistWrites) {
            return
        }

        const capturedScope = {
            ...ensureScopeInitialized(),
        }

        const physicalKey = resolvePhysicalKey(
            name,
            capturedScope
        )

        if (!physicalKey) {
            return
        }

        return enqueueKeyOperation(physicalKey, async () => {
            try {
                const db = await getDb()

                await db.delete(
                    STORE_NAME,
                    physicalKey
                )
            } catch (error) {
                if (isClosedConnectionError(error)) {
                    dbPromise = null
                }

                const message = getErrorMessage(error)

                console.error(
                    `[indexedDbStorage] Failed to remove "${name}":`,
                    error
                )

                if (isScopeCurrent(capturedScope)) {
                    useStorageStatusStore
                        .getState()
                        .markError(name, message)
                }
            }
        })
    },
}

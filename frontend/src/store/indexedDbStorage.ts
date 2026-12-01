import { openDB, type IDBPDatabase } from 'idb'
import type { StateStorage } from 'zustand/middleware'
import { useStorageStatusStore } from './storageStatusStore'

const DB_NAME = 'flowback-storage'
const STORE_NAME = 'zustand'

let dbPromise: Promise<IDBPDatabase> | null = null

function getErrorMessage(error: unknown): string {
    if (error instanceof Error && error.message) {
        return error.message
    }
    return 'IndexedDB storage operation failed'
}

function isClosedConnectionError(error: unknown): boolean {
    return (
        error instanceof Error &&
        (error.name === 'InvalidStateError' ||
            error.message.toLowerCase().includes('closing'))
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
    if (dbPromise) {
        try {
            const db = await dbPromise
            db.close()
        } catch {
            // Ignore failed connection during test reset
        }
        dbPromise = null
    }
}

export const indexedDbStorage: StateStorage = {
    getItem: async (name) => {
        try {
            const db = await getDb()
            const value = await db.get(STORE_NAME, name)
            return typeof value === 'string' ? value : null
        } catch (error) {
            if (isClosedConnectionError(error)) {
                dbPromise = null
            }
            const message = getErrorMessage(error)
            console.error(`[indexedDbStorage] Failed to read "${name}":`, error)
            useStorageStatusStore.getState().markError(name, message)
            return null
        }
    },

    setItem: async (name, value) => {
        useStorageStatusStore.getState().markWriteStart(name)
        try {
            const db = await getDb()
            await db.put(STORE_NAME, value, name)
            useStorageStatusStore.getState().markWriteSuccess(name)
        } catch (error) {
            if (isClosedConnectionError(error)) {
                dbPromise = null
            }
            const message = getErrorMessage(error)
            console.error(`[indexedDbStorage] Failed to write "${name}":`, error)
            useStorageStatusStore.getState().markError(name, message)
        }
    },

    removeItem: async (name) => {
        try {
            const db = await getDb()
            await db.delete(STORE_NAME, name)
        } catch (error) {
            if (isClosedConnectionError(error)) {
                dbPromise = null
            }
            const message = getErrorMessage(error)
            console.error(`[indexedDbStorage] Failed to remove "${name}":`, error)
            useStorageStatusStore.getState().markError(name, message)
        }
    },
}

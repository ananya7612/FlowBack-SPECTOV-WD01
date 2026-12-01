import { create } from 'zustand'
import { persist, createJSONStorage } from 'zustand/middleware'
import { indexedDbStorage } from './indexedDbStorage'
import { useStorageStatusStore } from './storageStatusStore'

export interface Workspace {
    id: string
    name: string
    description: string
    updatedAt: string
    isDemo?: boolean
}

const DEMO_WORKSPACES: Workspace[] = [
    {
        id: '1',
        name: 'Quarterly Sales Analysis',
        description: 'Sales performance and revenue trends',
        updatedAt: 'Demo workspace',
        isDemo: true,
    },
    {
        id: '2',
        name: 'Customer Insights',
        description: 'Customer behaviour and engagement',
        updatedAt: 'Demo workspace',
        isDemo: true,
    },
    {
        id: '3',
        name: 'Regional Performance',
        description: 'Regional business analytics',
        updatedAt: 'Demo workspace',
        isDemo: true,
    },
]

export const WORKSPACES_STORAGE_KEY = 'flowback-workspaces'

interface WorkspaceState {
    workspaces: Workspace[]
    addWorkspace: (name: string, description: string) => string
}

export const useWorkspaceStore = create<WorkspaceState>()(
    persist(
        (set) => ({
            workspaces: DEMO_WORKSPACES,

            addWorkspace: (name, description) => {
                const id = crypto.randomUUID()

                set((state) => ({
                    workspaces: [
                        {
                            id,
                            name,
                            description,
                            updatedAt: new Date().toISOString(),
                            isDemo: false,
                        },
                        ...state.workspaces,
                    ],
                }))

                return id
            },
        }),
        {
            name: WORKSPACES_STORAGE_KEY,
            storage: createJSONStorage(() => indexedDbStorage),
            partialize: (state) => ({
                workspaces: state.workspaces,
            }),
            onRehydrateStorage: () => (_state, error) => {
                const message = error
                    ? error instanceof Error
                        ? error.message
                        : 'Failed to hydrate workspaces from IndexedDB'
                    : null
                useStorageStatusStore
                    .getState()
                    .markHydrated(WORKSPACES_STORAGE_KEY, message)
            },
        }
    )
)

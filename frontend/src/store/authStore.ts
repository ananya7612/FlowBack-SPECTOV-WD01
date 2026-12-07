import { create } from 'zustand'
import { authApi } from '../api/auth'
import { ApiError, registerApiAuthBridge } from '../api/client'
import type { AuthResponse, UserResponse } from '../api/types'
import {
    flushPendingStorageOperations,
    getActiveStorageScope,
    setActiveStorageScope,
} from './indexedDbStorage'
import { useWorkspaceStore, WORKSPACES_STORAGE_KEY } from './workspaceStore'
import {
    STATE_ENGINE_STORAGE_KEY,
    useWorkspaceStateStore,
} from './workspaceStateStore'
import { SYNC_QUEUE_STORAGE_KEY, useSyncQueueStore } from './syncQueueStore'
import {
    NAVIGATION_STORAGE_KEY,
    useNavigationStore,
} from './navigationStore'
import { useStorageStatusStore } from './storageStatusStore'
import { cancelAllScheduledWorkspaceSyncs } from '../services/syncEngine'

export const AUTH_STORAGE_KEY = 'flowback-auth'

interface PersistedAuth {
    accessToken: string
    refreshToken: string
    sessionId: string | null
    user: UserResponse
}

function readPersistedAuth(): PersistedAuth | null {
    if (typeof window === 'undefined') return null
    try {
        const raw = window.localStorage.getItem(AUTH_STORAGE_KEY)
        if (!raw) return null
        const parsed = JSON.parse(raw) as Partial<PersistedAuth>
        if (
            typeof parsed.accessToken === 'string' &&
            typeof parsed.refreshToken === 'string' &&
            parsed.user &&
            typeof parsed.user.id === 'string'
        ) {
            return {
                accessToken: parsed.accessToken,
                refreshToken: parsed.refreshToken,
                sessionId:
                    typeof parsed.sessionId === 'string'
                        ? parsed.sessionId
                        : null,
                user: parsed.user,
            }
        }
        return null
    } catch {
        return null
    }
}

function writePersistedAuth(value: PersistedAuth | null): void {
    if (typeof window === 'undefined') return
    try {
        if (!value) {
            window.localStorage.removeItem(AUTH_STORAGE_KEY)
        } else {
            window.localStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify(value))
        }
    } catch {
        // Ignore storage quota or private browsing errors
    }
}

function getDefaultDeviceLabel(): string {
    if (typeof navigator === 'undefined') {
        return 'FlowBack Web'
    }
    const platform = navigator.platform || 'Web Browser'
    return `FlowBack Web (${platform})`.slice(0, 120)
}

export interface AuthState {
    accessToken: string | null
    refreshToken: string | null
    sessionId: string | null
    user: UserResponse | null
    isAuthenticated: boolean
    isBootstrapping: boolean
    hasBootstrapped: boolean
    authEpoch: number
    isSubmitting: boolean
    authError: string | null
    validationErrors: Record<string, string> | null

    login: (
        email: string,
        password: string,
        deviceLabel?: string
    ) => Promise<AuthResponse>
    register: (
        email: string,
        password: string,
        displayName: string
    ) => Promise<AuthResponse>
    logout: () => Promise<void>
    refreshSession: () => Promise<AuthResponse | null>
    bootstrapAuth: () => Promise<void>
    setSessionFromAuthResponse: (auth: AuthResponse) => void
    clearSession: () => void
    clearError: () => void
}

const initialPersisted = readPersistedAuth()

function resetDomainStoresInMemory(): void {
    useWorkspaceStore.getState().resetForAccountTransition()
    useWorkspaceStateStore.getState().resetForAccountTransition()
    useSyncQueueStore.getState().resetForAccountTransition()
    useNavigationStore.getState().resetForAccountTransition()
}

async function prepareAuthenticatedStorageScope(userId: string): Promise<void> {
    cancelAllScheduledWorkspaceSyncs()
    await flushPendingStorageOperations()
    setActiveStorageScope('user', userId)
    resetDomainStoresInMemory()
    await Promise.all([
        useWorkspaceStore.persist.rehydrate(),
        useWorkspaceStateStore.persist.rehydrate(),
        useSyncQueueStore.persist.rehydrate(),
        useNavigationStore.persist.rehydrate(),
    ])
}

export const useAuthStore = create<AuthState>()((set, get) => ({
    accessToken: initialPersisted?.accessToken ?? null,
    refreshToken: initialPersisted?.refreshToken ?? null,
    sessionId: initialPersisted?.sessionId ?? null,
    user: initialPersisted?.user ?? null,
    isAuthenticated: Boolean(
        initialPersisted?.accessToken && initialPersisted?.user
    ),
    isBootstrapping: Boolean(initialPersisted?.accessToken),
    hasBootstrapped: !initialPersisted?.accessToken,
    authEpoch: 0,
    isSubmitting: false,
    authError: null,
    validationErrors: null,

    setSessionFromAuthResponse: (auth) => {
        const previousUserId = get().user?.id ?? null
        const userChanged =
            previousUserId !== null && previousUserId !== auth.user.id
        const scope = getActiveStorageScope()

        const storageKeys = [
            WORKSPACES_STORAGE_KEY,
            STATE_ENGINE_STORAGE_KEY,
            SYNC_QUEUE_STORAGE_KEY,
            NAVIGATION_STORAGE_KEY,
        ]
        const statusBefore = useStorageStatusStore.getState().byKey
        const previouslyHydratedKeys = storageKeys.filter(
            (key) => statusBefore[key]?.hasHydrated
        )

        if (userChanged) {
            cancelAllScheduledWorkspaceSyncs()
            const nextScope = setActiveStorageScope('user', auth.user.id)
            resetDomainStoresInMemory()
            for (const key of previouslyHydratedKeys) {
                useStorageStatusStore
                    .getState()
                    .markHydrated(key, null, nextScope.epoch)
            }
        } else if (
            scope.mode !== 'user' ||
            scope.userId !== auth.user.id
        ) {
            const nextScope = setActiveStorageScope('user', auth.user.id)
            for (const key of previouslyHydratedKeys) {
                useStorageStatusStore
                    .getState()
                    .markHydrated(key, null, nextScope.epoch)
            }
        }

        const persisted: PersistedAuth = {
            accessToken: auth.accessToken,
            refreshToken: auth.refreshToken,
            sessionId: auth.sessionId,
            user: auth.user,
        }
        writePersistedAuth(persisted)
        set((state) => ({
            accessToken: auth.accessToken,
            refreshToken: auth.refreshToken,
            sessionId: auth.sessionId,
            user: auth.user,
            isAuthenticated: true,
            authEpoch: userChanged ? state.authEpoch + 1 : state.authEpoch,
            authError: null,
            validationErrors: null,
        }))
    },

    clearSession: () => {
        cancelAllScheduledWorkspaceSyncs()
        setActiveStorageScope('logged-out', null)
        resetDomainStoresInMemory()
        writePersistedAuth(null)
        set((state) => ({
            accessToken: null,
            refreshToken: null,
            sessionId: null,
            user: null,
            isAuthenticated: false,
            isBootstrapping: false,
            hasBootstrapped: true,
            authEpoch: state.authEpoch + 1,
        }))
    },

    clearError: () => {
        set({ authError: null, validationErrors: null })
    },

    login: async (email, password, deviceLabel) => {
        set({ isSubmitting: true, authError: null, validationErrors: null })
        try {
            const response = await authApi.login({
                email: email.trim(),
                password,
                deviceLabel: deviceLabel?.trim() || getDefaultDeviceLabel(),
            })
            const transitionEpoch = get().authEpoch + 1
            set({ authEpoch: transitionEpoch })
            await prepareAuthenticatedStorageScope(response.user.id)
            if (get().authEpoch !== transitionEpoch) {
                set({ isSubmitting: false })
                return response
            }
            get().setSessionFromAuthResponse(response)
            set({
                isSubmitting: false,
                isBootstrapping: false,
                hasBootstrapped: true,
            })
            return response
        } catch (err) {
            const message =
                err instanceof Error ? err.message : 'Unable to sign in.'
            const validationErrors =
                err instanceof ApiError ? err.validationErrors : null
            set({
                isSubmitting: false,
                authError: message,
                validationErrors,
            })
            throw err
        }
    },

    register: async (email, password, displayName) => {
        set({ isSubmitting: true, authError: null, validationErrors: null })
        const normalizedEmail = email.trim()
        const normalizedName = displayName.trim()
        try {
            await authApi.register({
                email: normalizedEmail,
                password,
                displayName: normalizedName,
            })

            const response = await authApi.login({
                email: normalizedEmail,
                password,
                deviceLabel: getDefaultDeviceLabel(),
            })
            const transitionEpoch = get().authEpoch + 1
            set({ authEpoch: transitionEpoch })
            await prepareAuthenticatedStorageScope(response.user.id)
            if (get().authEpoch !== transitionEpoch) {
                set({ isSubmitting: false })
                return response
            }
            get().setSessionFromAuthResponse(response)
            set({
                isSubmitting: false,
                isBootstrapping: false,
                hasBootstrapped: true,
            })
            return response
        } catch (err) {
            const message =
                err instanceof Error
                    ? err.message
                    : 'Unable to register account.'
            const validationErrors =
                err instanceof ApiError ? err.validationErrors : null
            set({
                isSubmitting: false,
                authError: message,
                validationErrors,
            })
            throw err
        }
    },

    logout: async () => {
        const currentToken = get().accessToken
        try {
            if (currentToken) {
                await authApi.logout()
            }
        } catch {
            // Even if network or server session revocation fails, clear local credentials
        } finally {
            get().clearSession()
            set({ authError: null, validationErrors: null })
        }
    },

    refreshSession: async () => {
        const refreshToken = get().refreshToken
        if (!refreshToken) {
            get().clearSession()
            return null
        }

        const startedEpoch = get().authEpoch
        const startedUserId = get().user?.id ?? null

        try {
            const response = await authApi.refresh({ refreshToken })
            if (
                get().authEpoch !== startedEpoch ||
                (startedUserId !== null && response.user.id !== startedUserId)
            ) {
                return null
            }
            get().setSessionFromAuthResponse(response)
            return response
        } catch (err) {
            if (
                get().authEpoch !== startedEpoch ||
                (get().user?.id ?? null) !== startedUserId
            ) {
                return null
            }
            if (
                err instanceof ApiError &&
                !err.isNetworkError &&
                (err.status === 401 || err.status === 403)
            ) {
                get().clearSession()
            }
            return null
        }
    },

    bootstrapAuth: async () => {
        const { accessToken, hasBootstrapped } = get()
        if (!accessToken) {
            set({ isBootstrapping: false, hasBootstrapped: true })
            return
        }
        if (hasBootstrapped) {
            return
        }

        const startedEpoch = get().authEpoch
        set({ isBootstrapping: true })
        try {
            const user = await authApi.me()
            if (get().authEpoch !== startedEpoch) {
                return
            }
            const current = get()
            if (current.accessToken && current.refreshToken) {
                writePersistedAuth({
                    accessToken: current.accessToken,
                    refreshToken: current.refreshToken,
                    sessionId: current.sessionId,
                    user,
                })
            }
            set({
                user,
                isAuthenticated: true,
                isBootstrapping: false,
                hasBootstrapped: true,
            })
        } catch (err) {
            if (get().authEpoch !== startedEpoch) {
                return
            }
            if (
                err instanceof ApiError &&
                (err.isNetworkError || err.status === 0 || err.status >= 500)
            ) {
                // Keep cached credentials so user retains offline local state access
                set({
                    isAuthenticated: Boolean(get().user),
                    isBootstrapping: false,
                    hasBootstrapped: true,
                })
                return
            }
            get().clearSession()
        }
    },
}))

registerApiAuthBridge({
    getAccessToken: () => useAuthStore.getState().accessToken,
    getRefreshToken: () => useAuthStore.getState().refreshToken,
    getAuthContextKey: () => {
        const state = useAuthStore.getState()
        return `${state.authEpoch}:${state.user?.id ?? ''}`
    },
    onTokensRefreshed: (auth) => {
        const current = useAuthStore.getState()
        if (!current.isAuthenticated || current.user?.id !== auth.user.id) {
            return
        }
        current.setSessionFromAuthResponse(auth)
    },
    onSessionExpired: () => {
        useAuthStore.getState().clearSession()
    },
})

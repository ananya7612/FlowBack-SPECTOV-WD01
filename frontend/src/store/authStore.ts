import { create } from 'zustand'
import { authApi } from '../api/auth'
import { ApiError, registerApiAuthBridge } from '../api/client'
import type { AuthResponse, UserResponse } from '../api/types'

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
    isSubmitting: false,
    authError: null,
    validationErrors: null,

    setSessionFromAuthResponse: (auth) => {
        const persisted: PersistedAuth = {
            accessToken: auth.accessToken,
            refreshToken: auth.refreshToken,
            sessionId: auth.sessionId,
            user: auth.user,
        }
        writePersistedAuth(persisted)
        set({
            accessToken: auth.accessToken,
            refreshToken: auth.refreshToken,
            sessionId: auth.sessionId,
            user: auth.user,
            isAuthenticated: true,
            authError: null,
            validationErrors: null,
        })
    },

    clearSession: () => {
        writePersistedAuth(null)
        set({
            accessToken: null,
            refreshToken: null,
            sessionId: null,
            user: null,
            isAuthenticated: false,
            isBootstrapping: false,
            hasBootstrapped: true,
        })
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

        try {
            const response = await authApi.refresh({ refreshToken })
            get().setSessionFromAuthResponse(response)
            return response
        } catch (err) {
            if (!(err instanceof ApiError && err.isNetworkError)) {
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

        set({ isBootstrapping: true })
        try {
            const user = await authApi.me()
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
            if (err instanceof ApiError && err.isNetworkError) {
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
    onTokensRefreshed: (auth) => {
        useAuthStore.getState().setSessionFromAuthResponse(auth)
    },
    onSessionExpired: () => {
        useAuthStore.getState().clearSession()
    },
})

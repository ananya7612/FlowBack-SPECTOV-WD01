import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { openDB } from 'idb'
import { apiRequest, ApiError, resetApiClientForTests } from '../api/client'
import type { AuthResponse, UserResponse } from '../api/types'
import { AUTH_STORAGE_KEY, useAuthStore } from './authStore'
import {
    flushPendingStorageOperations,
    getActiveStorageScope,
    getScopedStorageKey,
    resetDbConnectionForTests,
    resetStorageScopeForTests,
} from './indexedDbStorage'
import { useStorageStatusStore } from './storageStatusStore'
import {
    STATE_ENGINE_STORAGE_KEY,
    useWorkspaceStateStore,
} from './workspaceStateStore'
import {
    WORKSPACES_STORAGE_KEY,
    useWorkspaceStore,
} from './workspaceStore'
import { SYNC_QUEUE_STORAGE_KEY, useSyncQueueStore } from './syncQueueStore'

const userA: UserResponse = {
    id: 'aaaa1111-1111-1111-1111-111111111111',
    email: 'alice@flowback.dev',
    displayName: 'Alice Account',
    active: true,
    createdAt: '2026-12-01T10:00:00',
    updatedAt: '2026-12-01T10:00:00',
}

const authA: AuthResponse = {
    accessToken: 'expired-access-alice',
    refreshToken: 'valid-refresh-alice',
    tokenType: 'Bearer',
    expiresIn: 900,
    sessionId: 'aaaa2222-2222-2222-2222-222222222222',
    user: userA,
}

const userB: UserResponse = {
    id: 'bbbb1111-1111-1111-1111-111111111111',
    email: 'bob@flowback.dev',
    displayName: 'Bob Account',
    active: true,
    createdAt: '2026-12-01T10:00:00',
    updatedAt: '2026-12-01T10:00:00',
}

const authB: AuthResponse = {
    accessToken: 'access-bob',
    refreshToken: 'refresh-bob',
    tokenType: 'Bearer',
    expiresIn: 900,
    sessionId: 'bbbb2222-2222-2222-2222-222222222222',
    user: userB,
}

function jsonResponse(body: unknown, status = 200): Response {
    return new Response(JSON.stringify(body), {
        status,
        headers: { 'Content-Type': 'application/json' },
    })
}

async function clearTestIndexedDb() {
    await flushPendingStorageOperations()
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
}

describe('authStore token refresh and offline session preservation', () => {
    const fetchMock = vi.fn<typeof fetch>()

    beforeEach(async () => {
        resetApiClientForTests()
        window.localStorage.removeItem(AUTH_STORAGE_KEY)
        fetchMock.mockReset()
        vi.stubGlobal('fetch', fetchMock)

        useAuthStore.setState((state) => ({
            accessToken: null,
            refreshToken: null,
            sessionId: null,
            user: null,
            isAuthenticated: false,
            isBootstrapping: false,
            hasBootstrapped: true,
            authEpoch: state.authEpoch + 1,
            isSubmitting: false,
            authError: null,
            validationErrors: null,
        }))

        useWorkspaceStore.getState().resetForAccountTransition()
        useWorkspaceStateStore.getState().resetForAccountTransition()
        useSyncQueueStore.getState().resetForAccountTransition()

        await clearTestIndexedDb()
        resetStorageScopeForTests()

        useStorageStatusStore
            .getState()
            .resetKeyForTests(WORKSPACES_STORAGE_KEY, true)
        useStorageStatusStore
            .getState()
            .resetKeyForTests(STATE_ENGINE_STORAGE_KEY, true)
        useStorageStatusStore
            .getState()
            .resetKeyForTests(SYNC_QUEUE_STORAGE_KEY, true)
    })

    afterEach(async () => {
        await flushPendingStorageOperations()
        vi.unstubAllGlobals()
    })

    it('preserves cached authentication and user IndexedDB partition on offline refresh failure', async () => {
        fetchMock.mockImplementation(async (input) => {
            const url = String(input)
            if (url.endsWith('/v1/auth/login')) {
                return jsonResponse(authA, 200)
            }
            if (url.endsWith('/v1/auth/refresh')) {
                throw new TypeError('Failed to fetch')
            }
            return jsonResponse(
                {
                    status: 401,
                    error: 'Unauthorized',
                    message: 'JWT expired',
                    path: url,
                },
                401
            )
        })

        await useAuthStore.getState().login(userA.email, 'StrongPass123!')

        const wsId = '1111aaaa-1111-1111-1111-111111111111'
        useWorkspaceStateStore.getState().updateSession(wsId, {
            notes: 'Alice offline work preserved across refresh outage',
        })
        await flushPendingStorageOperations()

        const scopeBefore = getActiveStorageScope()
        expect(scopeBefore.mode).toBe('user')
        expect(scopeBefore.userId).toBe(userA.id)

        // Concurrent 401 + offline refresh failure must preserve cached auth & storage scope
        const [r1, r2] = await Promise.allSettled([
            apiRequest('/v1/workspaces'),
            apiRequest('/v1/auth/me'),
        ])

        expect(r1.status).toBe('rejected')
        expect(r2.status).toBe('rejected')
        if (r1.status === 'rejected') {
            expect(r1.reason).toBeInstanceOf(ApiError)
            expect((r1.reason as ApiError).isNetworkError).toBe(true)
        }

        // Direct refreshSession & bootstrapAuth while offline after 401 must also keep session
        expect(await useAuthStore.getState().refreshSession()).toBeNull()
        useAuthStore.setState({ hasBootstrapped: false })
        await useAuthStore.getState().bootstrapAuth()

        const authState = useAuthStore.getState()
        expect(authState.isAuthenticated).toBe(true)
        expect(authState.user?.id).toBe(userA.id)
        expect(authState.accessToken).toBe(authA.accessToken)
        expect(authState.refreshToken).toBe(authA.refreshToken)
        expect(window.localStorage.getItem(AUTH_STORAGE_KEY)).toContain(
            authA.refreshToken
        )

        const scopeAfter = getActiveStorageScope()
        expect(scopeAfter.mode).toBe('user')
        expect(scopeAfter.userId).toBe(userA.id)
        expect(scopeAfter.epoch).toBe(scopeBefore.epoch)
        expect(useWorkspaceStateStore.getState().sessions[wsId]?.notes).toBe(
            'Alice offline work preserved across refresh outage'
        )
    })

    it('expires session safely when server confirms refresh token is revoked or expired (401/403)', async () => {
        fetchMock.mockImplementation(async (input) => {
            const url = String(input)
            if (url.endsWith('/v1/auth/login')) {
                return jsonResponse(authA, 200)
            }
            if (url.endsWith('/v1/auth/refresh')) {
                return jsonResponse(
                    {
                        status: 401,
                        error: 'Unauthorized',
                        message: 'Refresh token has expired',
                        path: '/api/v1/auth/refresh',
                    },
                    401
                )
            }
            return jsonResponse(
                {
                    status: 401,
                    error: 'Unauthorized',
                    message: 'JWT expired',
                    path: url,
                },
                401
            )
        })

        await useAuthStore.getState().login(userA.email, 'StrongPass123!')

        const wsId = '2222bbbb-2222-2222-2222-222222222222'
        useWorkspaceStateStore.getState().updateSession(wsId, {
            notes: 'Preserved in scoped IndexedDB partition',
        })
        await flushPendingStorageOperations()

        await expect(apiRequest('/v1/workspaces')).rejects.toMatchObject({
            name: 'ApiError',
            status: 401,
        })

        const authState = useAuthStore.getState()
        expect(authState.isAuthenticated).toBe(false)
        expect(authState.accessToken).toBeNull()
        expect(authState.refreshToken).toBeNull()
        expect(authState.user).toBeNull()
        expect(window.localStorage.getItem(AUTH_STORAGE_KEY)).toBeNull()
        expect(getActiveStorageScope().mode).toBe('logged-out')
        expect(
            useWorkspaceStateStore.getState().sessions[wsId]
        ).toBeUndefined()

        // Persisted user partition remains preserved on disk for future re-login
        const db = await openDB('flowback-storage', 1)
        const saved = await db.get(
            'zustand',
            getScopedStorageKey(STATE_ENGINE_STORAGE_KEY, userA.id)
        )
        db.close()
        expect(typeof saved).toBe('string')
        expect(saved).toContain('Preserved in scoped IndexedDB partition')
    })

    it('updates tokens on successful concurrent refresh without switching user storage partition', async () => {
        const rotatedAuthA: AuthResponse = {
            ...authA,
            accessToken: 'rotated-access-alice-2',
            refreshToken: 'rotated-refresh-alice-2',
        }

        let refreshCalls = 0
        fetchMock.mockImplementation(async (input, init) => {
            const url = String(input)
            const authHeader = (init?.headers as Record<string, string>)?.[
                'Authorization'
            ]

            if (url.endsWith('/v1/auth/login')) {
                return jsonResponse(authA, 200)
            }
            if (url.endsWith('/v1/auth/refresh')) {
                refreshCalls += 1
                return jsonResponse(rotatedAuthA, 200)
            }
            if (authHeader === `Bearer ${authA.accessToken}`) {
                return jsonResponse(
                    {
                        status: 401,
                        error: 'Unauthorized',
                        message: 'JWT expired',
                        path: url,
                    },
                    401
                )
            }
            if (authHeader === `Bearer ${rotatedAuthA.accessToken}`) {
                return jsonResponse({ ok: true, url }, 200)
            }
            return jsonResponse({}, 404)
        })

        await useAuthStore.getState().login(userA.email, 'StrongPass123!')

        const wsId = '3333cccc-3333-3333-3333-333333333333'
        useWorkspaceStateStore.getState().updateSession(wsId, {
            notes: 'Must survive token rotation in memory',
        })

        const scopeBefore = getActiveStorageScope()
        const authEpochBefore = useAuthStore.getState().authEpoch
        const statusEpochBefore = useStorageStatusStore.getState().scopeEpoch

        const [r1, r2] = await Promise.all([
            apiRequest<{ ok: boolean }>('/v1/workspaces'),
            apiRequest<{ ok: boolean }>('/v1/auth/me'),
        ])

        expect(r1.ok).toBe(true)
        expect(r2.ok).toBe(true)
        expect(refreshCalls).toBe(1)

        const authAfter = useAuthStore.getState()
        expect(authAfter.accessToken).toBe(rotatedAuthA.accessToken)
        expect(authAfter.refreshToken).toBe(rotatedAuthA.refreshToken)
        expect(authAfter.authEpoch).toBe(authEpochBefore)

        const scopeAfter = getActiveStorageScope()
        expect(scopeAfter.mode).toBe('user')
        expect(scopeAfter.userId).toBe(userA.id)
        expect(scopeAfter.epoch).toBe(scopeBefore.epoch)
        expect(useStorageStatusStore.getState().scopeEpoch).toBe(
            statusEpochBefore
        )
        expect(useWorkspaceStateStore.getState().sessions[wsId]?.notes).toBe(
            'Must survive token rotation in memory'
        )
        expect(window.localStorage.getItem(AUTH_STORAGE_KEY)).toContain(
            rotatedAuthA.refreshToken
        )
    })

    it('drops stale refresh success and expiry from Account A after switching to Account B', async () => {
        let resolveSlowRefresh!: (res: Response) => void

        fetchMock.mockImplementation((input, init) => {
            const url = String(input)
            if (url.endsWith('/v1/auth/login')) {
                const body = JSON.parse(String(init?.body)) as { email: string }
                return Promise.resolve(
                    jsonResponse(
                        body.email.startsWith('bob') ? authB : authA,
                        200
                    )
                )
            }
            if (url.endsWith('/v1/auth/logout')) {
                return Promise.resolve(jsonResponse({ message: 'ok' }, 200))
            }
            if (url.endsWith('/v1/auth/refresh')) {
                return new Promise<Response>((resolve) => {
                    resolveSlowRefresh = resolve
                })
            }
            if (url.includes('/v1/workspaces')) {
                return Promise.resolve(
                    jsonResponse(
                        {
                            status: 401,
                            error: 'Unauthorized',
                            message: 'JWT expired',
                            path: url,
                        },
                        401
                    )
                )
            }
            return Promise.resolve(jsonResponse({}, 404))
        })

        // Case 1: Stale 200 OK refresh for Account A arrives after logging in as Account B
        await useAuthStore.getState().login(userA.email, 'StrongPass123!')
        const pendingReq1 = apiRequest('/v1/workspaces')

        await vi.waitFor(() => {
            expect(resolveSlowRefresh).toBeTypeOf('function')
        })

        await useAuthStore.getState().logout()
        await useAuthStore.getState().login(userB.email, 'StrongPass123!')

        resolveSlowRefresh(
            jsonResponse(
                {
                    ...authA,
                    accessToken: 'stale-alice-access',
                    refreshToken: 'stale-alice-refresh',
                },
                200
            )
        )

        await expect(pendingReq1).rejects.toMatchObject({ status: 401 })
        expect(useAuthStore.getState().isAuthenticated).toBe(true)
        expect(useAuthStore.getState().user?.id).toBe(userB.id)
        expect(useAuthStore.getState().accessToken).toBe(authB.accessToken)
        expect(getActiveStorageScope()).toMatchObject({
            mode: 'user',
            userId: userB.id,
        })

        // Case 2: Stale 401 refresh failure for Account A arrives after switching to Account B
        await useAuthStore.getState().logout()
        await useAuthStore.getState().login(userA.email, 'StrongPass123!')

        let captureSecondRefresh!: (res: Response) => void
        fetchMock.mockImplementation((input, init) => {
            const url = String(input)
            if (url.endsWith('/v1/auth/login')) {
                const body = JSON.parse(String(init?.body)) as { email: string }
                return Promise.resolve(
                    jsonResponse(
                        body.email.startsWith('bob') ? authB : authA,
                        200
                    )
                )
            }
            if (url.endsWith('/v1/auth/logout')) {
                return Promise.resolve(jsonResponse({ message: 'ok' }, 200))
            }
            if (url.endsWith('/v1/auth/refresh')) {
                return new Promise<Response>((resolve) => {
                    captureSecondRefresh = resolve
                })
            }
            return Promise.resolve(
                jsonResponse(
                    {
                        status: 401,
                        error: 'Unauthorized',
                        message: 'JWT expired',
                        path: url,
                    },
                    401
                )
            )
        })

        const pendingReq2 = apiRequest('/v1/workspaces')
        await vi.waitFor(() => {
            expect(captureSecondRefresh).toBeTypeOf('function')
        })

        await useAuthStore.getState().logout()
        await useAuthStore.getState().login(userB.email, 'StrongPass123!')

        captureSecondRefresh(
            jsonResponse(
                {
                    status: 401,
                    error: 'Unauthorized',
                    message: 'Refresh revoked',
                    path: '/api/v1/auth/refresh',
                },
                401
            )
        )

        await expect(pendingReq2).rejects.toMatchObject({ status: 401 })
        expect(useAuthStore.getState().isAuthenticated).toBe(true)
        expect(useAuthStore.getState().user?.id).toBe(userB.id)
        expect(useAuthStore.getState().accessToken).toBe(authB.accessToken)
        expect(getActiveStorageScope()).toMatchObject({
            mode: 'user',
            userId: userB.id,
        })
    })
})

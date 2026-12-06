import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import {
    ApiError,
    apiRequest,
    registerApiAuthBridge,
    resetApiClientForTests,
} from './client'
import type { AuthResponse } from './types'

describe('apiRequest client and token refresh', () => {
    const fetchMock = vi.fn<typeof fetch>()

    beforeEach(() => {
        resetApiClientForTests()
        fetchMock.mockReset()
        vi.stubGlobal('fetch', fetchMock)
    })

    afterEach(() => {
        vi.unstubAllGlobals()
    })

    it('injects Bearer token and returns parsed JSON response', async () => {
        registerApiAuthBridge({
            getAccessToken: () => 'access-1',
            getRefreshToken: () => 'refresh-1',
            onTokensRefreshed: () => undefined,
            onSessionExpired: () => undefined,
        })

        fetchMock.mockResolvedValueOnce(
            new Response(JSON.stringify({ id: 'u-1', email: 'a@b.com' }), {
                status: 200,
                headers: { 'Content-Type': 'application/json' },
            })
        )

        const result = await apiRequest<{ id: string; email: string }>(
            '/v1/auth/me'
        )

        expect(result).toEqual({ id: 'u-1', email: 'a@b.com' })
        expect(fetchMock).toHaveBeenCalledTimes(1)
        const [, init] = fetchMock.mock.calls[0]!
        expect((init?.headers as Record<string, string>)['Authorization']).toBe(
            'Bearer access-1'
        )
    })

    it('deduplicates concurrent 401 refresh calls and retries original requests with rotated token', async () => {
        let accessToken = 'expired-access'
        let refreshToken = 'valid-refresh-1'
        const onSessionExpired = vi.fn()

        const refreshedAuth: AuthResponse = {
            accessToken: 'fresh-access-2',
            refreshToken: 'fresh-refresh-2',
            tokenType: 'Bearer',
            expiresIn: 900,
            sessionId: 'sess-1',
            user: {
                id: 'user-1',
                email: 'demo@flowback.dev',
                displayName: 'Demo User',
                active: true,
                createdAt: '2026-12-01T00:00:00',
                updatedAt: '2026-12-01T00:00:00',
            },
        }

        registerApiAuthBridge({
            getAccessToken: () => accessToken,
            getRefreshToken: () => refreshToken,
            onTokensRefreshed: (auth) => {
                accessToken = auth.accessToken
                refreshToken = auth.refreshToken
            },
            onSessionExpired,
        })

        fetchMock.mockImplementation(async (input, init) => {
            const url = String(input)
            const authHeader = (init?.headers as Record<string, string>)?.[
                'Authorization'
            ]

            if (url.endsWith('/v1/auth/refresh')) {
                return new Response(JSON.stringify(refreshedAuth), {
                    status: 200,
                    headers: { 'Content-Type': 'application/json' },
                })
            }

            if (authHeader === 'Bearer expired-access') {
                return new Response(
                    JSON.stringify({
                        status: 401,
                        error: 'Unauthorized',
                        message: 'JWT expired',
                        path: url,
                        timestamp: '2026-12-02T00:00:00Z',
                    }),
                    { status: 401 }
                )
            }

            return new Response(JSON.stringify({ ok: true, url }), {
                status: 200,
                headers: { 'Content-Type': 'application/json' },
            })
        })

        const [r1, r2] = await Promise.all([
            apiRequest<{ ok: boolean }>('/v1/workspaces'),
            apiRequest<{ ok: boolean }>('/v1/auth/me'),
        ])

        expect(r1.ok).toBe(true)
        expect(r2.ok).toBe(true)
        expect(onSessionExpired).not.toHaveBeenCalled()

        const refreshCalls = fetchMock.mock.calls.filter(([url]) =>
            String(url).endsWith('/v1/auth/refresh')
        )
        expect(refreshCalls).toHaveLength(1)
        expect(accessToken).toBe('fresh-access-2')
        expect(refreshToken).toBe('fresh-refresh-2')
    })

    it('invokes onSessionExpired once and throws normalized ApiError when refresh returns 401 across concurrent calls', async () => {
        const onSessionExpired = vi.fn()

        registerApiAuthBridge({
            getAccessToken: () => 'expired-token',
            getRefreshToken: () => 'revoked-refresh',
            onTokensRefreshed: () => undefined,
            onSessionExpired,
        })

        let refreshCalls = 0
        fetchMock.mockImplementation(async (input) => {
            const url = String(input)
            if (url.endsWith('/v1/auth/refresh')) {
                refreshCalls += 1
                return new Response(
                    JSON.stringify({
                        status: 401,
                        error: 'Unauthorized',
                        message: 'Refresh token revoked',
                        path: '/api/v1/auth/refresh',
                        timestamp: '2026-12-02T00:00:00Z',
                    }),
                    { status: 401 }
                )
            }
            return new Response(
                JSON.stringify({
                    status: 401,
                    error: 'Unauthorized',
                    message: 'Session expired',
                    path: '/api/v1/workspaces',
                    timestamp: '2026-12-02T00:00:00Z',
                }),
                { status: 401 }
            )
        })

        const [res1, res2] = await Promise.allSettled([
            apiRequest('/v1/workspaces'),
            apiRequest('/v1/auth/me'),
        ])

        expect(res1.status).toBe('rejected')
        expect(res2.status).toBe('rejected')
        if (res1.status === 'rejected') {
            expect(res1.reason).toMatchObject({
                name: 'ApiError',
                status: 401,
                message: 'Session expired',
            })
        }
        expect(refreshCalls).toBe(1)
        expect(onSessionExpired).toHaveBeenCalledTimes(1)
    })

    it('preserves session without calling onSessionExpired when refresh fails offline and deduplicates concurrent requests', async () => {
        const onSessionExpired = vi.fn()
        const onTokensRefreshed = vi.fn()

        registerApiAuthBridge({
            getAccessToken: () => 'expired-token',
            getRefreshToken: () => 'valid-refresh',
            onTokensRefreshed,
            onSessionExpired,
        })

        let refreshCalls = 0
        fetchMock.mockImplementation(async (input) => {
            const url = String(input)
            if (url.endsWith('/v1/auth/refresh')) {
                refreshCalls += 1
                throw new TypeError('Failed to fetch')
            }
            return new Response(
                JSON.stringify({
                    status: 401,
                    error: 'Unauthorized',
                    message: 'JWT expired',
                    path: url,
                    timestamp: '2026-12-02T00:00:00Z',
                }),
                { status: 401 }
            )
        })

        const [res1, res2] = await Promise.allSettled([
            apiRequest('/v1/workspaces'),
            apiRequest('/v1/auth/me'),
        ])

        expect(res1.status).toBe('rejected')
        expect(res2.status).toBe('rejected')
        for (const result of [res1, res2]) {
            if (result.status === 'rejected') {
                expect(result.reason).toBeInstanceOf(ApiError)
                expect(result.reason).toMatchObject({
                    isNetworkError: true,
                    status: 0,
                    path: '/v1/auth/refresh',
                })
            }
        }
        expect(refreshCalls).toBe(1)
        expect(onTokensRefreshed).not.toHaveBeenCalled()
        expect(onSessionExpired).not.toHaveBeenCalled()
    })

    it('does not expire session on transient 503 error from refresh endpoint', async () => {
        const onSessionExpired = vi.fn()

        registerApiAuthBridge({
            getAccessToken: () => 'expired-token',
            getRefreshToken: () => 'valid-refresh',
            onTokensRefreshed: () => undefined,
            onSessionExpired,
        })

        fetchMock.mockImplementation(async (input) => {
            const url = String(input)
            if (url.endsWith('/v1/auth/refresh')) {
                return new Response(
                    JSON.stringify({
                        status: 503,
                        error: 'Service Unavailable',
                        message: 'Backend temporarily unavailable',
                        path: '/api/v1/auth/refresh',
                    }),
                    { status: 503 }
                )
            }
            return new Response(
                JSON.stringify({
                    status: 401,
                    error: 'Unauthorized',
                    message: 'JWT expired',
                    path: url,
                }),
                { status: 401 }
            )
        })

        await expect(apiRequest('/v1/workspaces')).rejects.toMatchObject({
            name: 'ApiError',
            status: 503,
            isNetworkError: false,
        })
        expect(onSessionExpired).not.toHaveBeenCalled()
    })

    it('ignores stale refresh responses when auth context changes mid-flight', async () => {
        let contextKey = '1:user-a'
        let accessToken = 'expired-a'
        let refreshToken = 'refresh-a'
        const onTokensRefreshed = vi.fn()
        const onSessionExpired = vi.fn()

        registerApiAuthBridge({
            getAccessToken: () => accessToken,
            getRefreshToken: () => refreshToken,
            getAuthContextKey: () => contextKey,
            onTokensRefreshed,
            onSessionExpired,
        })

        let resolveRefresh!: (res: Response) => void
        fetchMock.mockImplementation((input) => {
            const url = String(input)
            if (url.endsWith('/v1/auth/refresh')) {
                return new Promise<Response>((resolve) => {
                    resolveRefresh = resolve
                })
            }
            return Promise.resolve(
                new Response(
                    JSON.stringify({
                        status: 401,
                        error: 'Unauthorized',
                        message: 'JWT expired',
                        path: url,
                    }),
                    { status: 401 }
                )
            )
        })

        const pendingRequest = apiRequest('/v1/workspaces')

        // Wait for refresh request to be initiated
        await vi.waitFor(() => {
            expect(
                fetchMock.mock.calls.some(([url]) =>
                    String(url).endsWith('/v1/auth/refresh')
                )
            ).toBe(true)
        })

        // Account switches to B while Account A's refresh is in flight
        contextKey = '2:user-b'
        accessToken = 'access-b'
        refreshToken = 'refresh-b'

        resolveRefresh(
            new Response(
                JSON.stringify({
                    accessToken: 'stale-fresh-a',
                    refreshToken: 'stale-refresh-a',
                    tokenType: 'Bearer',
                    expiresIn: 900,
                    sessionId: 'sess-a',
                    user: {
                        id: 'user-a',
                        email: 'a@flowback.dev',
                        displayName: 'User A',
                        active: true,
                        createdAt: '2026-12-01T00:00:00',
                        updatedAt: '2026-12-01T00:00:00',
                    },
                }),
                { status: 200 }
            )
        )

        await expect(pendingRequest).rejects.toMatchObject({
            name: 'ApiError',
            status: 401,
        })
        expect(onTokensRefreshed).not.toHaveBeenCalled()
        expect(onSessionExpired).not.toHaveBeenCalled()
    })

    it('wraps network failures in ApiError with isNetworkError=true', async () => {
        registerApiAuthBridge({
            getAccessToken: () => null,
            getRefreshToken: () => null,
            onTokensRefreshed: () => undefined,
            onSessionExpired: () => undefined,
        })

        fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'))

        try {
            await apiRequest('/v1/workspaces')
            expect.fail('Expected ApiError to be thrown')
        } catch (err) {
            expect(err).toBeInstanceOf(ApiError)
            const apiErr = err as ApiError
            expect(apiErr.isNetworkError).toBe(true)
            expect(apiErr.status).toBe(0)
        }
    })
})

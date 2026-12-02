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

    it('invokes onSessionExpired and throws normalized ApiError when refresh fails', async () => {
        const onSessionExpired = vi.fn()

        registerApiAuthBridge({
            getAccessToken: () => 'expired-token',
            getRefreshToken: () => 'revoked-refresh',
            onTokensRefreshed: () => undefined,
            onSessionExpired,
        })

        fetchMock.mockImplementation(async (input) => {
            const url = String(input)
            if (url.endsWith('/v1/auth/refresh')) {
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

        await expect(apiRequest('/v1/workspaces')).rejects.toMatchObject({
            name: 'ApiError',
            status: 401,
            message: 'Session expired',
        })
        expect(onSessionExpired).toHaveBeenCalled()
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

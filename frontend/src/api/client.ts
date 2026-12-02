import type { ApiErrorResponse, AuthResponse } from './types'

export class ApiError extends Error {
    status: number
    error: string
    path: string
    validationErrors: Record<string, string> | null
    isNetworkError: boolean

    constructor(options: {
        message: string
        status: number
        error?: string
        path?: string
        validationErrors?: Record<string, string> | null
        isNetworkError?: boolean
    }) {
        super(options.message)
        this.name = 'ApiError'
        this.status = options.status
        this.error = options.error ?? 'API Error'
        this.path = options.path ?? ''
        this.validationErrors = options.validationErrors ?? null
        this.isNetworkError = options.isNetworkError ?? false
    }
}

export interface ApiAuthBridge {
    getAccessToken: () => string | null
    getRefreshToken: () => string | null
    onTokensRefreshed: (auth: AuthResponse) => void
    onSessionExpired: () => void
}

let authBridge: ApiAuthBridge = {
    getAccessToken: () => null,
    getRefreshToken: () => null,
    onTokensRefreshed: () => undefined,
    onSessionExpired: () => undefined,
}

let inFlightRefresh: Promise<string | null> | null = null

export function registerApiAuthBridge(bridge: ApiAuthBridge): void {
    authBridge = bridge
}

export function resetApiClientForTests(): void {
    inFlightRefresh = null
}

export function getApiBaseUrl(): string {
    const raw = (import.meta.env.VITE_API_BASE_URL as string | undefined) ?? '/api'
    return raw.trim().replace(/\/+$/, '') || '/api'
}

export function buildApiUrl(path: string): string {
    const normalizedPath = path.startsWith('/') ? path : `/${path}`
    const base = getApiBaseUrl()

    if (base.endsWith('/api')) {
        return `${base}${normalizedPath}`
    }

    if (normalizedPath.startsWith('/v1/')) {
        return `${base}/api${normalizedPath}`
    }

    return `${base}${normalizedPath}`
}

async function parseErrorResponse(
    response: Response,
    fallbackPath: string
): Promise<ApiError> {
    let payload: Partial<ApiErrorResponse> | null = null

    try {
        const text = await response.text()
        if (text) {
            payload = JSON.parse(text) as Partial<ApiErrorResponse>
        }
    } catch {
        payload = null
    }

    const firstValidationMessage = payload?.validationErrors
        ? Object.values(payload.validationErrors)[0]
        : undefined

    const message =
        payload?.message ||
        firstValidationMessage ||
        response.statusText ||
        `Request failed with status ${response.status}`

    return new ApiError({
        message,
        status: payload?.status ?? response.status,
        error: payload?.error ?? response.statusText,
        path: payload?.path ?? fallbackPath,
        validationErrors: payload?.validationErrors ?? null,
    })
}

async function performRefreshToken(): Promise<string | null> {
    if (inFlightRefresh) {
        return inFlightRefresh
    }

    const refreshToken = authBridge.getRefreshToken()
    if (!refreshToken) {
        return null
    }

    inFlightRefresh = (async () => {
        try {
            const response = await fetch(buildApiUrl('/v1/auth/refresh'), {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    Accept: 'application/json',
                },
                body: JSON.stringify({ refreshToken }),
            })

            if (!response.ok) {
                authBridge.onSessionExpired()
                return null
            }

            const data = (await response.json()) as AuthResponse
            authBridge.onTokensRefreshed(data)
            return data.accessToken
        } catch {
            return null
        } finally {
            inFlightRefresh = null
        }
    })()

    return inFlightRefresh
}

export interface ApiRequestOptions {
    method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
    body?: unknown
    headers?: Record<string, string>
    auth?: boolean
    retryOnUnauthorized?: boolean
    signal?: AbortSignal
}

const AUTH_NO_RETRY_PATHS = new Set([
    '/v1/auth/login',
    '/v1/auth/register',
    '/v1/auth/refresh',
])

export async function apiRequest<T>(
    path: string,
    options: ApiRequestOptions = {}
): Promise<T> {
    const {
        method = 'GET',
        body,
        headers = {},
        auth = true,
        retryOnUnauthorized = true,
        signal,
    } = options

    const requestHeaders: Record<string, string> = {
        Accept: 'application/json',
        ...headers,
    }

    if (body !== undefined && !requestHeaders['Content-Type']) {
        requestHeaders['Content-Type'] = 'application/json'
    }

    if (auth) {
        const token = authBridge.getAccessToken()
        if (token) {
            requestHeaders['Authorization'] = `Bearer ${token}`
        }
    }

    const executeFetch = async (
        overrideToken?: string
    ): Promise<Response> => {
        const finalHeaders = overrideToken
            ? {
                  ...requestHeaders,
                  Authorization: `Bearer ${overrideToken}`,
              }
            : requestHeaders

        try {
            return await fetch(buildApiUrl(path), {
                method,
                headers: finalHeaders,
                body: body !== undefined ? JSON.stringify(body) : undefined,
                signal,
            })
        } catch (err) {
            throw new ApiError({
                message:
                    err instanceof Error && err.message
                        ? err.message
                        : 'Network error: unable to reach FlowBack server.',
                status: 0,
                error: 'Network Error',
                path,
                isNetworkError: true,
            })
        }
    }

    let response = await executeFetch()

    const normalizedPath = path.split('?')[0] ?? path
    if (
        response.status === 401 &&
        auth &&
        retryOnUnauthorized &&
        !AUTH_NO_RETRY_PATHS.has(normalizedPath)
    ) {
        const newAccessToken = await performRefreshToken()
        if (newAccessToken) {
            response = await executeFetch(newAccessToken)
        } else if (authBridge.getRefreshToken()) {
            authBridge.onSessionExpired()
        }
    }

    if (!response.ok) {
        const apiError = await parseErrorResponse(response, path)
        if (
            apiError.status === 401 &&
            auth &&
            !AUTH_NO_RETRY_PATHS.has(normalizedPath)
        ) {
            authBridge.onSessionExpired()
        }
        throw apiError
    }

    if (response.status === 204) {
        return undefined as T
    }

    const text = await response.text()
    if (!text) {
        return undefined as T
    }

    return JSON.parse(text) as T
}

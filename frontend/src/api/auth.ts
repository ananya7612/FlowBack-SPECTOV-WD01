import { apiRequest } from './client'
import type {
    AuthResponse,
    DeviceSessionResponse,
    LoginRequest,
    LogoutResponse,
    RefreshTokenRequest,
    RegisterRequest,
    UserResponse,
} from './types'

export const authApi = {
    register(payload: RegisterRequest): Promise<UserResponse> {
        return apiRequest<UserResponse>('/v1/auth/register', {
            method: 'POST',
            body: payload,
            auth: false,
            retryOnUnauthorized: false,
        })
    },

    login(payload: LoginRequest): Promise<AuthResponse> {
        return apiRequest<AuthResponse>('/v1/auth/login', {
            method: 'POST',
            body: payload,
            auth: false,
            retryOnUnauthorized: false,
        })
    },

    refresh(payload: RefreshTokenRequest): Promise<AuthResponse> {
        return apiRequest<AuthResponse>('/v1/auth/refresh', {
            method: 'POST',
            body: payload,
            auth: false,
            retryOnUnauthorized: false,
        })
    },

    logout(): Promise<LogoutResponse> {
        return apiRequest<LogoutResponse>('/v1/auth/logout', {
            method: 'POST',
        })
    },

    me(): Promise<UserResponse> {
        return apiRequest<UserResponse>('/v1/auth/me', {
            method: 'GET',
        })
    },

    listSessions(): Promise<DeviceSessionResponse[]> {
        return apiRequest<DeviceSessionResponse[]>('/v1/auth/sessions', {
            method: 'GET',
        })
    },

    revokeSession(sessionId: string): Promise<LogoutResponse> {
        return apiRequest<LogoutResponse>(
            `/v1/auth/sessions/${encodeURIComponent(sessionId)}`,
            {
                method: 'DELETE',
            }
        )
    },
}

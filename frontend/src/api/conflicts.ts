import { apiRequest } from './client'
import type {
    ConflictResponse,
    ConflictStatus,
    PagedResponse,
    ResolveConflictRequest,
} from './types'

export const conflictsApi = {
    list(
        workspaceId: string,
        status?: ConflictStatus,
        page = 0,
        size = 20
    ): Promise<PagedResponse<ConflictResponse>> {
        const params = new URLSearchParams({
            page: String(page),
            size: String(size),
        })
        if (status) {
            params.set('status', status)
        }
        return apiRequest<PagedResponse<ConflictResponse>>(
            `/v1/workspaces/${workspaceId}/conflicts?${params.toString()}`,
            { method: 'GET' }
        )
    },

    getById(
        workspaceId: string,
        conflictId: string
    ): Promise<ConflictResponse> {
        return apiRequest<ConflictResponse>(
            `/v1/workspaces/${workspaceId}/conflicts/${conflictId}`,
            { method: 'GET' }
        )
    },

    resolve(
        workspaceId: string,
        conflictId: string,
        payload: ResolveConflictRequest
    ): Promise<ConflictResponse> {
        return apiRequest<ConflictResponse>(
            `/v1/workspaces/${workspaceId}/conflicts/${conflictId}/resolve`,
            {
                method: 'POST',
                body: payload,
            }
        )
    },
}

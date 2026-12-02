import { apiRequest } from './client'
import type {
    CreateWorkspaceRequest,
    PagedResponse,
    UpdateWorkspaceRequest,
    WorkspaceResponse,
} from './types'

export const workspacesApi = {
    list(page = 0, size = 20): Promise<PagedResponse<WorkspaceResponse>> {
        return apiRequest<PagedResponse<WorkspaceResponse>>(
            `/v1/workspaces?page=${page}&size=${size}`,
            { method: 'GET' }
        )
    },

    create(payload: CreateWorkspaceRequest): Promise<WorkspaceResponse> {
        return apiRequest<WorkspaceResponse>('/v1/workspaces', {
            method: 'POST',
            body: payload,
        })
    },

    getById(workspaceId: string): Promise<WorkspaceResponse> {
        return apiRequest<WorkspaceResponse>(`/v1/workspaces/${workspaceId}`, {
            method: 'GET',
        })
    },

    update(
        workspaceId: string,
        payload: UpdateWorkspaceRequest
    ): Promise<WorkspaceResponse> {
        return apiRequest<WorkspaceResponse>(`/v1/workspaces/${workspaceId}`, {
            method: 'PUT',
            body: payload,
        })
    },

    remove(workspaceId: string): Promise<void> {
        return apiRequest<void>(`/v1/workspaces/${workspaceId}`, {
            method: 'DELETE',
        })
    },
}

import { apiRequest } from './client'
import type {
    CreateSnapshotRequest,
    PagedResponse,
    WorkspaceSnapshotResponse,
} from './types'

export const snapshotsApi = {
    create(
        workspaceId: string,
        payload: CreateSnapshotRequest
    ): Promise<WorkspaceSnapshotResponse> {
        return apiRequest<WorkspaceSnapshotResponse>(
            `/v1/workspaces/${workspaceId}/snapshots`,
            {
                method: 'POST',
                body: payload,
            }
        )
    },

    list(
        workspaceId: string,
        page = 0,
        size = 20
    ): Promise<PagedResponse<WorkspaceSnapshotResponse>> {
        return apiRequest<PagedResponse<WorkspaceSnapshotResponse>>(
            `/v1/workspaces/${workspaceId}/snapshots?page=${page}&size=${size}`,
            { method: 'GET' }
        )
    },

    getLatest(workspaceId: string): Promise<WorkspaceSnapshotResponse> {
        return apiRequest<WorkspaceSnapshotResponse>(
            `/v1/workspaces/${workspaceId}/snapshots/latest`,
            { method: 'GET' }
        )
    },

    getByVersion(
        workspaceId: string,
        version: number
    ): Promise<WorkspaceSnapshotResponse> {
        return apiRequest<WorkspaceSnapshotResponse>(
            `/v1/workspaces/${workspaceId}/snapshots/version/${version}`,
            { method: 'GET' }
        )
    },

    getById(
        workspaceId: string,
        snapshotId: string
    ): Promise<WorkspaceSnapshotResponse> {
        return apiRequest<WorkspaceSnapshotResponse>(
            `/v1/workspaces/${workspaceId}/snapshots/${snapshotId}`,
            { method: 'GET' }
        )
    },
}

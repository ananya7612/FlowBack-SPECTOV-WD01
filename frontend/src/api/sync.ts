import { apiRequest } from './client'
import type { SyncRequest, SyncResponse } from './types'

export const syncApi = {
    synchronize(
        workspaceId: string,
        payload: SyncRequest
    ): Promise<SyncResponse> {
        return apiRequest<SyncResponse>(`/v1/workspaces/${workspaceId}/sync`, {
            method: 'POST',
            body: payload,
            // Backend returns HTTP 409 with a structured SyncResponse when a stale-version conflict occurs
            acceptStatuses: [409],
        })
    },
}

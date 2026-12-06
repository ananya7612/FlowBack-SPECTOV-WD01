import { apiRequest } from './client'
import type { PagedResponse, RecoveryEventResponse } from './types'

export const recoveryEventsApi = {
    list(
        workspaceId: string,
        page = 0,
        size = 10
    ): Promise<PagedResponse<RecoveryEventResponse>> {
        return apiRequest<PagedResponse<RecoveryEventResponse>>(
            `/v1/workspaces/${workspaceId}/recovery-events?page=${page}&size=${size}`,
            { method: 'GET' }
        )
    },
}

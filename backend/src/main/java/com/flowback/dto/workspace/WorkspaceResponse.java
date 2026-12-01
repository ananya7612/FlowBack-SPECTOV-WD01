package com.flowback.dto.workspace;

import com.flowback.entity.Workspace;

import java.time.LocalDateTime;
import java.util.UUID;

public record WorkspaceResponse(
        UUID id,
        String name,
        String dashboardId,
        String clientSlug,
        Integer currentServerVersion,
        Integer schemaVersion,
        String role,
        LocalDateTime createdAt,
        LocalDateTime updatedAt
) {
    public static WorkspaceResponse from(Workspace workspace, String role) {
        return new WorkspaceResponse(
                workspace.getId(),
                workspace.getName(),
                workspace.getDashboardId(),
                workspace.getClientSlug(),
                workspace.getCurrentServerVersion(),
                workspace.getSchemaVersion(),
                role,
                workspace.getCreatedAt(),
                workspace.getUpdatedAt()
        );
    }
}

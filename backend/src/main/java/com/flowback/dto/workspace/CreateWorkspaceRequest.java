package com.flowback.dto.workspace;

import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Size;

import java.util.UUID;

public record CreateWorkspaceRequest(
        UUID id,

        @NotBlank(message = "Workspace name is required")
        @Size(max = 80, message = "Workspace name must not exceed 80 characters")
        String name,

        @Size(max = 120, message = "Dashboard ID must not exceed 120 characters")
        String dashboardId,

        @Size(max = 120, message = "Client slug must not exceed 120 characters")
        String clientSlug,

        @Min(value = 1, message = "Schema version must be at least 1")
        Integer schemaVersion
) {
}

package com.flowback.dto.snapshot;

import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Size;
import tools.jackson.databind.JsonNode;

import java.util.UUID;

public record CreateSnapshotRequest(
        UUID id,

        @NotNull(message = "snapshotJson is required")
        JsonNode snapshotJson,

        @Min(value = 1, message = "Schema version must be at least 1")
        Integer schemaVersion,

        @Size(max = 32, message = "Reason must not exceed 32 characters")
        String reason
) {
}

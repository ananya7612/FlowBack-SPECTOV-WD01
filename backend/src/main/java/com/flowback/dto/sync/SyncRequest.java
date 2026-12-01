package com.flowback.dto.sync;

import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Size;
import tools.jackson.databind.JsonNode;

public record SyncRequest(
        @NotBlank(message = "idempotencyKey is required")
        @Size(max = 128, message = "idempotencyKey must not exceed 128 characters")
        String idempotencyKey,

        @NotNull(message = "baseServerVersion is required")
        @Min(value = 0, message = "baseServerVersion must be at least 0")
        Integer baseServerVersion,

        @NotNull(message = "localRevision is required")
        @Min(value = 0, message = "localRevision must be at least 0")
        Integer localRevision,

        @NotNull(message = "schemaVersion is required")
        @Min(value = 1, message = "schemaVersion must be at least 1")
        Integer schemaVersion,

        @NotNull(message = "snapshotJson is required")
        JsonNode snapshotJson
) {
}

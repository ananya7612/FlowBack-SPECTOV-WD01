package com.flowback.dto.conflict;

import com.flowback.entity.ConflictResolutionStrategy;
import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.NotNull;
import tools.jackson.databind.JsonNode;

public record ResolveConflictRequest(
        @NotNull(message = "strategy is required")
        ConflictResolutionStrategy strategy,

        JsonNode mergedSnapshotJson,

        @Min(value = 1, message = "schemaVersion must be at least 1")
        Integer schemaVersion
) {
}

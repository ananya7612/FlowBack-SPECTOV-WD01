package com.flowback.dto.conflict;

import com.flowback.entity.StateConflict;
import tools.jackson.core.JacksonException;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

import java.time.LocalDateTime;
import java.util.UUID;

public record ConflictResponse(
        UUID id,
        UUID workspaceId,
        UUID syncOperationId,
        Integer baseServerVersion,
        Integer serverVersion,
        UUID serverSnapshotId,
        JsonNode serverSnapshotJson,
        JsonNode clientSnapshotJson,
        String status,
        String resolutionStrategy,
        UUID resolvedSnapshotId,
        UUID resolvedByUserId,
        LocalDateTime createdAt,
        LocalDateTime resolvedAt
) {
    public static ConflictResponse from(StateConflict conflict, ObjectMapper objectMapper) {
        JsonNode clientJson = parseJson(conflict.getClientSnapshotJson(), objectMapper, "client_snapshot_json");
        JsonNode serverJson = conflict.getServerSnapshot() != null
                ? parseJson(conflict.getServerSnapshot().getSnapshotJson(), objectMapper, "snapshot_json")
                : null;

        return new ConflictResponse(
                conflict.getId(),
                conflict.getWorkspace().getId(),
                conflict.getSyncOperation() != null ? conflict.getSyncOperation().getId() : null,
                conflict.getBaseServerVersion(),
                conflict.getServerVersion(),
                conflict.getServerSnapshot() != null ? conflict.getServerSnapshot().getId() : null,
                serverJson,
                clientJson,
                conflict.getStatus(),
                conflict.getResolutionStrategy(),
                conflict.getResolvedSnapshot() != null ? conflict.getResolvedSnapshot().getId() : null,
                conflict.getResolvedByUser() != null ? conflict.getResolvedByUser().getId() : null,
                conflict.getCreatedAt(),
                conflict.getResolvedAt()
        );
    }

    private static JsonNode parseJson(String rawJson, ObjectMapper objectMapper, String fieldName) {
        try {
            return objectMapper.readTree(rawJson);
        } catch (JacksonException ex) {
            throw new IllegalStateException("Stored " + fieldName + " is not valid JSON", ex);
        }
    }
}

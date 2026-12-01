package com.flowback.dto.snapshot;

import com.flowback.entity.WorkspaceSnapshot;
import tools.jackson.core.JacksonException;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

import java.time.LocalDateTime;
import java.util.UUID;

public record WorkspaceSnapshotResponse(
        UUID id,
        UUID workspaceId,
        Integer serverVersion,
        Integer schemaVersion,
        JsonNode snapshotJson,
        String reason,
        UUID createdByUserId,
        UUID deviceSessionId,
        LocalDateTime createdAt
) {
    public static WorkspaceSnapshotResponse from(WorkspaceSnapshot snapshot, ObjectMapper objectMapper) {
        JsonNode parsedJson;
        try {
            parsedJson = objectMapper.readTree(snapshot.getSnapshotJson());
        } catch (JacksonException ex) {
            throw new IllegalStateException("Stored snapshot_json is not valid JSON", ex);
        }

        return new WorkspaceSnapshotResponse(
                snapshot.getId(),
                snapshot.getWorkspace().getId(),
                snapshot.getServerVersion(),
                snapshot.getSchemaVersion(),
                parsedJson,
                snapshot.getReason(),
                snapshot.getCreatedByUser().getId(),
                snapshot.getDeviceSession() != null ? snapshot.getDeviceSession().getId() : null,
                snapshot.getCreatedAt()
        );
    }
}

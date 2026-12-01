package com.flowback.dto.recovery;

import com.flowback.entity.RecoveryEvent;
import tools.jackson.core.JacksonException;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

import java.time.LocalDateTime;
import java.util.UUID;

public record RecoveryEventResponse(
        UUID id,
        UUID workspaceId,
        UUID actorUserId,
        UUID deviceSessionId,
        String eventType,
        UUID sourceSnapshotId,
        UUID targetSnapshotId,
        JsonNode detailsJson,
        LocalDateTime createdAt
) {
    public static RecoveryEventResponse from(RecoveryEvent event, ObjectMapper objectMapper) {
        JsonNode details = null;
        if (event.getDetailsJson() != null && !event.getDetailsJson().isBlank()) {
            try {
                details = objectMapper.readTree(event.getDetailsJson());
            } catch (JacksonException ex) {
                throw new IllegalStateException("Stored details_json is not valid JSON", ex);
            }
        }

        return new RecoveryEventResponse(
                event.getId(),
                event.getWorkspace().getId(),
                event.getActorUser().getId(),
                event.getDeviceSession() != null ? event.getDeviceSession().getId() : null,
                event.getEventType(),
                event.getSourceSnapshot() != null ? event.getSourceSnapshot().getId() : null,
                event.getTargetSnapshot() != null ? event.getTargetSnapshot().getId() : null,
                details,
                event.getCreatedAt()
        );
    }
}

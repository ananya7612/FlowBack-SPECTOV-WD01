package com.flowback.dto.auth;

import com.flowback.entity.DeviceSession;

import java.time.LocalDateTime;
import java.util.UUID;

public record DeviceSessionResponse(
        UUID id,
        String deviceLabel,
        LocalDateTime lastSeenAt,
        LocalDateTime expiresAt,
        LocalDateTime createdAt,
        boolean currentSession
) {
    public static DeviceSessionResponse from(DeviceSession session, UUID currentSessionId) {
        return new DeviceSessionResponse(
                session.getId(),
                session.getDeviceLabel(),
                session.getLastSeenAt(),
                session.getExpiresAt(),
                session.getCreatedAt(),
                currentSessionId != null && currentSessionId.equals(session.getId())
        );
    }
}

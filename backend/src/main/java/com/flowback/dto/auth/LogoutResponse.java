package com.flowback.dto.auth;

import java.util.UUID;

public record LogoutResponse(
        String message,
        UUID sessionId
) {
}

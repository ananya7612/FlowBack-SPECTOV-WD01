package com.flowback.security;

import java.util.UUID;

public record AuthenticatedPrincipal(
        UUID userId,
        UUID deviceSessionId
) {
}

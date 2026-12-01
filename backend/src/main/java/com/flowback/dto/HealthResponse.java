package com.flowback.dto;

import java.time.Instant;

public record HealthResponse(
        String status,
        String application,
        DatabaseHealth database,
        Instant timestamp
) {
    public record DatabaseHealth(
            String status,
            String product,
            String error
    ) {
    }
}

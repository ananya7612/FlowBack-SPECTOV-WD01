package com.flowback.controller;

import com.flowback.config.SecurityConfig;
import com.flowback.dto.HealthResponse;
import com.flowback.repository.DeviceSessionRepository;
import com.flowback.security.JwtAuthenticationFilter;
import com.flowback.security.JwtService;
import com.flowback.security.RestAccessDeniedHandler;
import com.flowback.security.RestAuthenticationEntryPoint;
import com.flowback.service.HealthService;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.webmvc.test.autoconfigure.WebMvcTest;
import org.springframework.context.annotation.Import;
import org.springframework.test.context.TestPropertySource;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;

import java.time.Instant;

import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

@WebMvcTest(HealthController.class)
@Import({
        SecurityConfig.class,
        JwtService.class,
        JwtAuthenticationFilter.class,
        RestAuthenticationEntryPoint.class,
        RestAccessDeniedHandler.class
})
@TestPropertySource(properties = {
        "flowback.security.jwt.secret=test-only-256-bit-secret-key-0123456789abcdef",
        "flowback.security.jwt.issuer=flowback-api"
})
class HealthControllerTest {

    @Autowired
    private MockMvc mockMvc;

    @MockitoBean
    private HealthService healthService;

    @MockitoBean
    private DeviceSessionRepository deviceSessionRepository;

    @Test
    void returnsOkWhenDatabaseIsUpWithoutAuthentication() throws Exception {
        when(healthService.checkHealth()).thenReturn(
                new HealthResponse(
                        "UP",
                        "flowback-backend",
                        new HealthResponse.DatabaseHealth("UP", "MySQL 8.0.45", null),
                        Instant.parse("2026-12-01T00:00:00Z")
                )
        );

        mockMvc.perform(get("/api/v1/health"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("UP"))
                .andExpect(jsonPath("$.application").value("flowback-backend"))
                .andExpect(jsonPath("$.database.status").value("UP"))
                .andExpect(jsonPath("$.database.product").value("MySQL 8.0.45"));
    }

    @Test
    void returnsServiceUnavailableWhenDatabaseIsDown() throws Exception {
        when(healthService.checkHealth()).thenReturn(
                new HealthResponse(
                        "DOWN",
                        "flowback-backend",
                        new HealthResponse.DatabaseHealth("DOWN", null, "Database connectivity check failed"),
                        Instant.parse("2026-12-01T00:00:00Z")
                )
        );

        mockMvc.perform(get("/api/v1/health"))
                .andExpect(status().isServiceUnavailable())
                .andExpect(jsonPath("$.status").value("DOWN"))
                .andExpect(jsonPath("$.database.status").value("DOWN"));
    }
}

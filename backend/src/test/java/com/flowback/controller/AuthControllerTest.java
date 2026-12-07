package com.flowback.controller;

import com.flowback.config.SecurityConfig;
import com.flowback.dto.auth.AuthResponse;
import com.flowback.dto.auth.DeviceSessionResponse;
import com.flowback.dto.auth.LogoutResponse;
import com.flowback.dto.auth.UserResponse;
import com.flowback.entity.DeviceSession;
import com.flowback.entity.User;
import com.flowback.exception.BadRequestException;
import com.flowback.exception.DuplicateEmailException;
import com.flowback.exception.ResourceNotFoundException;
import com.flowback.exception.UnauthorizedException;
import com.flowback.repository.DeviceSessionRepository;
import com.flowback.security.AuthenticatedPrincipal;
import com.flowback.security.JwtAuthenticationFilter;
import com.flowback.security.JwtService;
import com.flowback.security.RestAccessDeniedHandler;
import com.flowback.security.RestAuthenticationEntryPoint;
import com.flowback.service.AuthService;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.webmvc.test.autoconfigure.WebMvcTest;
import org.springframework.context.annotation.Import;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.security.access.AccessDeniedException;
import org.springframework.test.context.TestPropertySource;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;

import java.time.LocalDateTime;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.options;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

@WebMvcTest(AuthController.class)
@Import({
        SecurityConfig.class,
        JwtService.class,
        JwtAuthenticationFilter.class,
        RestAuthenticationEntryPoint.class,
        RestAccessDeniedHandler.class
})
@TestPropertySource(properties = {
        "flowback.security.jwt.secret=test-only-256-bit-secret-key-0123456789abcdef",
        "flowback.security.jwt.issuer=flowback-api",
        "flowback.security.jwt.access-token-ttl-seconds=900",
        "flowback.security.cors.allowed-origins=http://localhost:5173"
})
class AuthControllerTest {

    @Autowired
    private MockMvc mockMvc;

    @Autowired
    private JwtService jwtService;

    @MockitoBean
    private AuthService authService;

    @MockitoBean
    private DeviceSessionRepository deviceSessionRepository;

    @Test
    void registerReturnsCreatedAndValidatesInputsAndConflicts() throws Exception {
        UUID userId = UUID.randomUUID();
        LocalDateTime now = LocalDateTime.of(2026, 12, 1, 10, 0);
        when(authService.register(any())).thenReturn(
                new UserResponse(userId, "alice@example.com", "Alice", true, now, now)
        );

        mockMvc.perform(post("/api/v1/auth/register")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {
                                  "email": "alice@example.com",
                                  "password": "StrongPassword1!",
                                  "displayName": "Alice"
                                }
                                """))
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.id").value(userId.toString()))
                .andExpect(jsonPath("$.email").value("alice@example.com"))
                .andExpect(jsonPath("$.passwordHash").doesNotExist());

        // 400 validation error for short password and bad email
        mockMvc.perform(post("/api/v1/auth/register")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {
                                  "email": "not-an-email",
                                  "password": "short",
                                  "displayName": ""
                                }
                                """))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.status").value(400))
                .andExpect(jsonPath("$.validationErrors.email").exists())
                .andExpect(jsonPath("$.validationErrors.password").exists());

        // 409 duplicate email
        when(authService.register(any())).thenThrow(new DuplicateEmailException("Email already registered"));
        mockMvc.perform(post("/api/v1/auth/register")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {
                                  "email": "alice@example.com",
                                  "password": "StrongPassword1!",
                                  "displayName": "Alice"
                                }
                                """))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.status").value(409));
    }

    @Test
    void loginAndRefreshWorkPubliclyAndReturnUnauthorizedOnFailure() throws Exception {
        UUID userId = UUID.randomUUID();
        UUID sessionId = UUID.randomUUID();
        LocalDateTime now = LocalDateTime.of(2026, 12, 1, 10, 0);
        UserResponse userDto = new UserResponse(userId, "alice@example.com", "Alice", true, now, now);

        when(authService.login(any())).thenReturn(
                new AuthResponse("jwt-access", "opaque-refresh", "Bearer", 900, sessionId, userDto)
        );

        mockMvc.perform(post("/api/v1/auth/login")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {
                                  "email": "alice@example.com",
                                  "password": "StrongPassword1!",
                                  "deviceLabel": "Chrome"
                                }
                                """))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.accessToken").value("jwt-access"))
                .andExpect(jsonPath("$.refreshToken").value("opaque-refresh"))
                .andExpect(jsonPath("$.tokenType").value("Bearer"))
                .andExpect(jsonPath("$.sessionId").value(sessionId.toString()));

        when(authService.login(any())).thenThrow(new UnauthorizedException("Invalid email or password"));
        mockMvc.perform(post("/api/v1/auth/login")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {
                                  "email": "alice@example.com",
                                  "password": "wrong-password"
                                }
                                """))
                .andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.status").value(401));

        when(authService.refresh(any())).thenReturn(
                new AuthResponse("new-jwt", "new-refresh", "Bearer", 900, sessionId, userDto)
        );
        mockMvc.perform(post("/api/v1/auth/refresh")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {
                                  "refreshToken": "opaque-refresh"
                                }
                                """))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.accessToken").value("new-jwt"))
                .andExpect(jsonPath("$.refreshToken").value("new-refresh"));
    }

    @Test
    void meAndLogoutRequireValidJwtAndRejectInvalidJwt() throws Exception {
        // Missing token -> 401
        mockMvc.perform(get("/api/v1/auth/me"))
                .andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.status").value(401));

        // Invalid/tampered token -> 401
        mockMvc.perform(get("/api/v1/auth/me")
                        .header(HttpHeaders.AUTHORIZATION, "Bearer invalid.jwt.token"))
                .andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.status").value(401));

        // Valid JWT -> 200 on /me and /logout
        UUID userId = UUID.randomUUID();
        UUID sessionId = UUID.randomUUID();
        String jwt = jwtService.generateAccessToken(userId, sessionId);
        stubActiveDeviceSession(userId, sessionId);
        LocalDateTime now = LocalDateTime.of(2026, 12, 1, 10, 0);

        when(authService.getCurrentUser(new AuthenticatedPrincipal(userId, sessionId)))
                .thenReturn(new UserResponse(userId, "alice@example.com", "Alice", true, now, now));
        when(authService.logout(new AuthenticatedPrincipal(userId, sessionId)))
                .thenReturn(new LogoutResponse("Logged out successfully", sessionId));

        mockMvc.perform(get("/api/v1/auth/me")
                        .header(HttpHeaders.AUTHORIZATION, "Bearer " + jwt))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.id").value(userId.toString()))
                .andExpect(jsonPath("$.email").value("alice@example.com"));

        mockMvc.perform(post("/api/v1/auth/logout")
                        .header(HttpHeaders.AUTHORIZATION, "Bearer " + jwt))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.sessionId").value(sessionId.toString()));

        // Forbidden handler -> 403
        when(authService.getCurrentUser(any())).thenThrow(new AccessDeniedException("Forbidden"));
        mockMvc.perform(get("/api/v1/auth/me")
                        .header(HttpHeaders.AUTHORIZATION, "Bearer " + jwt))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.status").value(403));
    }

    @Test
    void allowsConfiguredFrontendCorsPreflight() throws Exception {
        mockMvc.perform(options("/api/v1/auth/login")
                        .header(HttpHeaders.ORIGIN, "http://localhost:5173")
                        .header(HttpHeaders.ACCESS_CONTROL_REQUEST_METHOD, "POST"))
                .andExpect(status().isOk())
                .andExpect(header().string(HttpHeaders.ACCESS_CONTROL_ALLOW_ORIGIN, "http://localhost:5173"));
    }

    @Test
    void rejectsDisallowedCorsOriginAndIncludesSecurityHeaders() throws Exception {
        mockMvc.perform(options("/api/v1/auth/login")
                        .header(HttpHeaders.ORIGIN, "https://evil.example.com")
                        .header(HttpHeaders.ACCESS_CONTROL_REQUEST_METHOD, "POST"))
                .andExpect(header().doesNotExist(HttpHeaders.ACCESS_CONTROL_ALLOW_ORIGIN));

        mockMvc.perform(get("/api/v1/auth/me"))
                .andExpect(status().isUnauthorized())
                .andExpect(header().string("X-Content-Type-Options", "nosniff"))
                .andExpect(header().string("X-Frame-Options", "DENY"))
                .andExpect(header().string("Referrer-Policy", "strict-origin-when-cross-origin"));
    }

    @Test
    void sessionListingAndRevocationEnforceAuthOwnershipAndInvalidateRevokedAccessJwt() throws Exception {
        mockMvc.perform(get("/api/v1/auth/sessions"))
                .andExpect(status().isUnauthorized());

        UUID userId = UUID.randomUUID();
        UUID currentSessionId = UUID.randomUUID();
        UUID otherSessionId = UUID.randomUUID();
        UUID foreignSessionId = UUID.randomUUID();

        String currentJwt = jwtService.generateAccessToken(userId, currentSessionId);
        String otherJwt = jwtService.generateAccessToken(userId, otherSessionId);
        stubActiveDeviceSession(userId, currentSessionId);

        LocalDateTime now = LocalDateTime.of(2026, 12, 6, 11, 30);
        when(authService.listActiveSessions(new AuthenticatedPrincipal(userId, currentSessionId)))
                .thenReturn(List.of(
                        new DeviceSessionResponse(currentSessionId, "Desktop Chrome", now, now.plusDays(30), now.minusHours(1), true),
                        new DeviceSessionResponse(otherSessionId, "Mobile Safari", now.minusMinutes(10), now.plusDays(29), now.minusDays(1), false)
                ));

        mockMvc.perform(get("/api/v1/auth/sessions")
                        .header(HttpHeaders.AUTHORIZATION, "Bearer " + currentJwt))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$[0].id").value(currentSessionId.toString()))
                .andExpect(jsonPath("$[0].currentSession").value(true))
                .andExpect(jsonPath("$[0].refreshTokenHash").doesNotExist())
                .andExpect(jsonPath("$[0].previousRefreshTokenHash").doesNotExist())
                .andExpect(jsonPath("$[1].id").value(otherSessionId.toString()))
                .andExpect(jsonPath("$[1].currentSession").value(false));

        // Self-revocation -> 400
        when(authService.revokeSession(new AuthenticatedPrincipal(userId, currentSessionId), currentSessionId))
                .thenThrow(new BadRequestException("Cannot revoke the current active session; use logout instead"));
        mockMvc.perform(delete("/api/v1/auth/sessions/" + currentSessionId)
                        .header(HttpHeaders.AUTHORIZATION, "Bearer " + currentJwt))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.status").value(400));

        // Foreign / missing session -> 404
        when(authService.revokeSession(new AuthenticatedPrincipal(userId, currentSessionId), foreignSessionId))
                .thenThrow(new ResourceNotFoundException("Device session not found"));
        mockMvc.perform(delete("/api/v1/auth/sessions/" + foreignSessionId)
                        .header(HttpHeaders.AUTHORIZATION, "Bearer " + currentJwt))
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.status").value(404));

        // Revoking another owned session -> 200
        when(authService.revokeSession(new AuthenticatedPrincipal(userId, currentSessionId), otherSessionId))
                .thenReturn(new LogoutResponse("Device session revoked", otherSessionId));
        mockMvc.perform(delete("/api/v1/auth/sessions/" + otherSessionId)
                        .header(HttpHeaders.AUTHORIZATION, "Bearer " + currentJwt))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.sessionId").value(otherSessionId.toString()));

        // Access JWT belonging to the revoked session is immediately rejected by JwtAuthenticationFilter (401)
        User user = new User();
        user.setId(userId);
        user.setActive(true);
        DeviceSession revokedOther = new DeviceSession();
        revokedOther.setId(otherSessionId);
        revokedOther.setUser(user);
        revokedOther.setRevokedAt(LocalDateTime.now(ZoneOffset.UTC));
        revokedOther.setExpiresAt(LocalDateTime.now(ZoneOffset.UTC).plusDays(7));
        when(deviceSessionRepository.findByIdAndUserIdWithUser(otherSessionId, userId))
                .thenReturn(Optional.of(revokedOther));

        mockMvc.perform(get("/api/v1/auth/me")
                        .header(HttpHeaders.AUTHORIZATION, "Bearer " + otherJwt))
                .andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.status").value(401));
    }

    private void stubActiveDeviceSession(UUID userId, UUID sessionId) {
        User user = new User();
        user.setId(userId);
        user.setActive(true);

        DeviceSession session = new DeviceSession();
        session.setId(sessionId);
        session.setUser(user);
        session.setExpiresAt(LocalDateTime.now(ZoneOffset.UTC).plusDays(7));
        when(deviceSessionRepository.findByIdAndUserIdWithUser(sessionId, userId))
                .thenReturn(Optional.of(session));
    }
}

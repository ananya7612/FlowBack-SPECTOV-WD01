package com.flowback.security;

import com.flowback.entity.DeviceSession;
import com.flowback.entity.User;
import com.flowback.repository.DeviceSessionRepository;
import jakarta.servlet.FilterChain;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpHeaders;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.mock.web.MockHttpServletResponse;
import org.springframework.security.core.context.SecurityContextHolder;

import java.time.LocalDateTime;
import java.time.ZoneOffset;
import java.util.Optional;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

class JwtAuthenticationFilterTest {

    private static final String TEST_SECRET = "test-only-256-bit-secret-key-0123456789abcdef";

    private JwtService jwtService;
    private DeviceSessionRepository deviceSessionRepository;
    private JwtAuthenticationFilter filter;

    @BeforeEach
    void setUp() {
        jwtService = new JwtService(new JwtProperties(TEST_SECRET, "flowback-api", 900, 2592000));
        deviceSessionRepository = mock(DeviceSessionRepository.class);
        filter = new JwtAuthenticationFilter(jwtService, deviceSessionRepository);
        SecurityContextHolder.clearContext();
    }

    @AfterEach
    void tearDown() {
        SecurityContextHolder.clearContext();
    }

    @Test
    void authenticatesWhenSessionAndUserAreActive() throws Exception {
        UUID userId = UUID.randomUUID();
        UUID sessionId = UUID.randomUUID();
        String token = jwtService.generateAccessToken(userId, sessionId);

        DeviceSession session = session(userId, sessionId, true, null, LocalDateTime.now(ZoneOffset.UTC).plusHours(2));
        when(deviceSessionRepository.findByIdAndUserIdWithUser(sessionId, userId))
                .thenReturn(Optional.of(session));

        MockHttpServletRequest request = new MockHttpServletRequest();
        MockHttpServletResponse response = new MockHttpServletResponse();
        request.addHeader(HttpHeaders.AUTHORIZATION, "Bearer " + token);
        FilterChain chain = mock(FilterChain.class);

        filter.doFilter(request, response, chain);

        verify(chain).doFilter(request, response);
        assertThat(SecurityContextHolder.getContext().getAuthentication()).isNotNull();
        assertThat(SecurityContextHolder.getContext().getAuthentication().getPrincipal())
                .isEqualTo(new AuthenticatedPrincipal(userId, sessionId));
    }

    @Test
    void rejectsRevokedExpiredMissingOrInactiveUserSessions() throws Exception {
        UUID userId = UUID.randomUUID();
        UUID sessionId = UUID.randomUUID();
        String token = jwtService.generateAccessToken(userId, sessionId);
        LocalDateTime now = LocalDateTime.now(ZoneOffset.UTC);

        // 1. Revoked session
        DeviceSession revoked = session(userId, sessionId, true, now.minusSeconds(10), now.plusHours(1));
        when(deviceSessionRepository.findByIdAndUserIdWithUser(sessionId, userId)).thenReturn(Optional.of(revoked));
        runFilterWithToken(token);
        assertThat(SecurityContextHolder.getContext().getAuthentication()).isNull();

        // 2. Expired device session
        DeviceSession expired = session(userId, sessionId, true, null, now.minusMinutes(1));
        when(deviceSessionRepository.findByIdAndUserIdWithUser(sessionId, userId)).thenReturn(Optional.of(expired));
        runFilterWithToken(token);
        assertThat(SecurityContextHolder.getContext().getAuthentication()).isNull();

        // 3. Inactive user
        DeviceSession inactiveUser = session(userId, sessionId, false, null, now.plusHours(1));
        when(deviceSessionRepository.findByIdAndUserIdWithUser(sessionId, userId)).thenReturn(Optional.of(inactiveUser));
        runFilterWithToken(token);
        assertThat(SecurityContextHolder.getContext().getAuthentication()).isNull();

        // 4. Missing session
        when(deviceSessionRepository.findByIdAndUserIdWithUser(sessionId, userId)).thenReturn(Optional.empty());
        runFilterWithToken(token);
        assertThat(SecurityContextHolder.getContext().getAuthentication()).isNull();
    }

    private void runFilterWithToken(String token) throws Exception {
        MockHttpServletRequest request = new MockHttpServletRequest();
        request.addHeader(HttpHeaders.AUTHORIZATION, "Bearer " + token);
        FilterChain chain = mock(FilterChain.class);
        filter.doFilter(request, new MockHttpServletResponse(), chain);
    }

    private DeviceSession session(
            UUID userId,
            UUID sessionId,
            boolean userActive,
            LocalDateTime revokedAt,
            LocalDateTime expiresAt
    ) {
        User user = new User();
        user.setId(userId);
        user.setActive(userActive);

        DeviceSession session = new DeviceSession();
        session.setId(sessionId);
        session.setUser(user);
        session.setRevokedAt(revokedAt);
        session.setExpiresAt(expiresAt);
        return session;
    }
}

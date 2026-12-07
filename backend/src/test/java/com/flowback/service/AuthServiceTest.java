package com.flowback.service;

import com.flowback.dto.auth.AuthResponse;
import com.flowback.dto.auth.DeviceSessionResponse;
import com.flowback.dto.auth.LoginRequest;
import com.flowback.dto.auth.LogoutResponse;
import com.flowback.dto.auth.RefreshTokenRequest;
import com.flowback.dto.auth.RegisterRequest;
import com.flowback.dto.auth.UserResponse;
import com.flowback.entity.DeviceSession;
import com.flowback.entity.User;
import com.flowback.exception.BadRequestException;
import com.flowback.exception.DuplicateEmailException;
import com.flowback.exception.ResourceNotFoundException;
import com.flowback.exception.UnauthorizedException;
import com.flowback.repository.DeviceSessionRepository;
import com.flowback.repository.UserRepository;
import com.flowback.security.AuthenticatedPrincipal;
import com.flowback.security.JwtProperties;
import com.flowback.security.JwtService;
import com.flowback.security.TokenHashService;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.security.crypto.bcrypt.BCryptPasswordEncoder;
import org.springframework.security.crypto.password.PasswordEncoder;

import java.time.LocalDateTime;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

class AuthServiceTest {

    private static final String TEST_SECRET = "test-only-256-bit-secret-key-0123456789abcdef";

    private UserRepository userRepository;
    private DeviceSessionRepository deviceSessionRepository;
    private PasswordEncoder passwordEncoder;
    private JwtService jwtService;
    private TokenHashService tokenHashService;
    private AuthService authService;

    @BeforeEach
    void setUp() {
        userRepository = mock(UserRepository.class);
        deviceSessionRepository = mock(DeviceSessionRepository.class);
        passwordEncoder = new BCryptPasswordEncoder();
        JwtProperties jwtProperties = new JwtProperties(TEST_SECRET, "flowback-api", 900, 2592000);
        jwtService = new JwtService(jwtProperties);
        tokenHashService = new TokenHashService();
        authService = new AuthService(
                userRepository,
                deviceSessionRepository,
                passwordEncoder,
                jwtService,
                tokenHashService,
                jwtProperties
        );
    }

    @Test
    void registersUserWithBcryptPasswordAndActiveFlag() {
        when(userRepository.existsByEmail("alice@example.com")).thenReturn(false);
        when(userRepository.save(any(User.class))).thenAnswer(inv -> inv.getArgument(0));

        UserResponse response = authService.register(
                new RegisterRequest("  Alice@Example.com ", "StrongPass123!", "  Alice Doe ")
        );

        ArgumentCaptor<User> userCaptor = ArgumentCaptor.forClass(User.class);
        verify(userRepository).save(userCaptor.capture());
        User saved = userCaptor.getValue();

        assertThat(saved.getId()).isNotNull();
        assertThat(saved.getEmail()).isEqualTo("alice@example.com");
        assertThat(saved.getDisplayName()).isEqualTo("Alice Doe");
        assertThat(saved.isActive()).isTrue();
        assertThat(saved.getPasswordHash()).isNotEqualTo("StrongPass123!");
        assertThat(passwordEncoder.matches("StrongPass123!", saved.getPasswordHash())).isTrue();
        assertThat(saved.getCreatedAt()).isNotNull();
        assertThat(saved.getUpdatedAt()).isNotNull();

        assertThat(response.email()).isEqualTo("alice@example.com");
        assertThat(response.displayName()).isEqualTo("Alice Doe");
        assertThat(response.active()).isTrue();
    }

    @Test
    void rejectsDuplicateEmailRegistrationWithConflictException() {
        when(userRepository.existsByEmail("alice@example.com")).thenReturn(true);

        assertThatThrownBy(() -> authService.register(
                new RegisterRequest("alice@example.com", "StrongPass123!", "Alice")
        )).isInstanceOf(DuplicateEmailException.class);

        verify(userRepository, never()).save(any());
    }

    @Test
    void logsInActiveUserAndStoresOnlySha256RefreshTokenHash() {
        User user = activeUser("alice@example.com", "StrongPass123!");
        when(userRepository.findByEmail("alice@example.com")).thenReturn(Optional.of(user));
        when(deviceSessionRepository.save(any(DeviceSession.class))).thenAnswer(inv -> inv.getArgument(0));

        AuthResponse response = authService.login(
                new LoginRequest("alice@example.com", "StrongPass123!", "Chrome on Windows")
        );

        ArgumentCaptor<DeviceSession> sessionCaptor = ArgumentCaptor.forClass(DeviceSession.class);
        verify(deviceSessionRepository).save(sessionCaptor.capture());
        DeviceSession savedSession = sessionCaptor.getValue();

        assertThat(response.accessToken()).isNotBlank();
        assertThat(response.refreshToken()).isNotBlank();
        assertThat(response.tokenType()).isEqualTo("Bearer");
        assertThat(response.expiresIn()).isEqualTo(900L);
        assertThat(response.sessionId()).isEqualTo(savedSession.getId());
        assertThat(response.user().email()).isEqualTo("alice@example.com");

        assertThat(savedSession.getDeviceLabel()).isEqualTo("Chrome on Windows");
        assertThat(savedSession.getRefreshTokenHash()).isNotEqualTo(response.refreshToken());
        assertThat(savedSession.getRefreshTokenHash()).isEqualTo(tokenHashService.sha256Hex(response.refreshToken()));
        assertThat(savedSession.getPreviousRefreshTokenHash()).isNull();
        assertThat(savedSession.getExpiresAt()).isAfter(savedSession.getLastSeenAt());
    }

    @Test
    void rejectsInvalidCredentialsAndInactiveAccounts() {
        User user = activeUser("alice@example.com", "StrongPass123!");
        when(userRepository.findByEmail("alice@example.com")).thenReturn(Optional.of(user));

        assertThatThrownBy(() -> authService.login(
                new LoginRequest("alice@example.com", "WrongPassword!", "Laptop")
        )).isInstanceOf(UnauthorizedException.class);

        user.setActive(false);
        assertThatThrownBy(() -> authService.login(
                new LoginRequest("alice@example.com", "StrongPass123!", "Laptop")
        )).isInstanceOf(UnauthorizedException.class);

        verify(deviceSessionRepository, never()).save(any());
    }

    @Test
    void rotatesRefreshTokenAndUpdatesLastSeenAt() {
        User user = activeUser("alice@example.com", "StrongPass123!");
        String oldRawToken = "initial-opaque-refresh-token";
        String oldHash = tokenHashService.sha256Hex(oldRawToken);

        DeviceSession session = activeSession(user, oldHash, null);
        when(deviceSessionRepository.findByAnyRefreshTokenHashForUpdate(oldHash)).thenReturn(Optional.of(session));
        when(deviceSessionRepository.save(any(DeviceSession.class))).thenAnswer(inv -> inv.getArgument(0));

        AuthResponse response = authService.refresh(new RefreshTokenRequest(oldRawToken));

        assertThat(response.refreshToken()).isNotEqualTo(oldRawToken);
        assertThat(response.accessToken()).isNotBlank();
        assertThat(session.getPreviousRefreshTokenHash()).isEqualTo(oldHash);
        assertThat(session.getRefreshTokenHash()).isEqualTo(tokenHashService.sha256Hex(response.refreshToken()));
        assertThat(session.getRevokedAt()).isNull();
    }

    @Test
    void rejectsExpiredRefreshTokenAndRevokesSession() {
        User user = activeUser("alice@example.com", "StrongPass123!");
        String rawToken = "expired-opaque-token";
        String hash = tokenHashService.sha256Hex(rawToken);

        DeviceSession session = activeSession(user, hash, null);
        session.setExpiresAt(LocalDateTime.now(ZoneOffset.UTC).minusMinutes(1));
        when(deviceSessionRepository.findByAnyRefreshTokenHashForUpdate(hash)).thenReturn(Optional.of(session));
        when(deviceSessionRepository.save(any(DeviceSession.class))).thenAnswer(inv -> inv.getArgument(0));

        assertThatThrownBy(() -> authService.refresh(new RefreshTokenRequest(rawToken)))
                .isInstanceOf(UnauthorizedException.class);

        assertThat(session.getRevokedAt()).isNotNull();
        assertThat(session.getRevokedReason()).isEqualTo("expired");
        assertThat(session.getRefreshTokenHash()).isNull();
    }

    @Test
    void detectsPreviousRefreshTokenReuseAndRevokesSession() {
        User user = activeUser("alice@example.com", "StrongPass123!");
        String reusedPreviousToken = "already-rotated-token";
        String previousHash = tokenHashService.sha256Hex(reusedPreviousToken);
        String currentHash = tokenHashService.sha256Hex("current-valid-token");

        DeviceSession session = activeSession(user, currentHash, previousHash);
        when(deviceSessionRepository.findByAnyRefreshTokenHashForUpdate(previousHash)).thenReturn(Optional.of(session));
        when(deviceSessionRepository.save(any(DeviceSession.class))).thenAnswer(inv -> inv.getArgument(0));

        assertThatThrownBy(() -> authService.refresh(new RefreshTokenRequest(reusedPreviousToken)))
                .isInstanceOf(UnauthorizedException.class);

        assertThat(session.getRevokedAt()).isNotNull();
        assertThat(session.getRevokedReason()).isEqualTo("refresh_token_reuse");
        assertThat(session.getRefreshTokenHash()).isNull();
        assertThat(session.getPreviousRefreshTokenHash()).isNull();
    }

    @Test
    void logsOutOnlyCurrentDeviceSession() {
        User user = activeUser("alice@example.com", "StrongPass123!");
        DeviceSession currentSession = activeSession(user, "current-hash", "prev-hash");
        AuthenticatedPrincipal principal = new AuthenticatedPrincipal(user.getId(), currentSession.getId());

        when(deviceSessionRepository.findByIdAndUserId(currentSession.getId(), user.getId()))
                .thenReturn(Optional.of(currentSession));
        when(deviceSessionRepository.save(any(DeviceSession.class))).thenAnswer(inv -> inv.getArgument(0));

        LogoutResponse response = authService.logout(principal);

        assertThat(response.sessionId()).isEqualTo(currentSession.getId());
        assertThat(currentSession.getRevokedAt()).isNotNull();
        assertThat(currentSession.getRevokedReason()).isEqualTo("logout");
        assertThat(currentSession.getRefreshTokenHash()).isNull();
        assertThat(currentSession.getPreviousRefreshTokenHash()).isNull();
        verify(deviceSessionRepository, never()).findAllByUserId(any());
    }

    @Test
    void listsOnlyActiveNonRevokedSessionsOwnedByAuthenticatedUser() {
        User user = activeUser("alice@example.com", "StrongPass123!");
        DeviceSession currentSession = activeSession(user, "hash-1", null);
        currentSession.setDeviceLabel("Current Chrome");

        DeviceSession secondDevice = activeSession(user, "hash-2", null);
        secondDevice.setDeviceLabel("Work Laptop");

        DeviceSession revokedSession = activeSession(user, "hash-3", null);
        revokedSession.setRevokedAt(LocalDateTime.now(ZoneOffset.UTC).minusMinutes(2));

        DeviceSession expiredSession = activeSession(user, "hash-4", null);
        expiredSession.setExpiresAt(LocalDateTime.now(ZoneOffset.UTC).minusMinutes(1));

        AuthenticatedPrincipal principal = new AuthenticatedPrincipal(user.getId(), currentSession.getId());

        when(deviceSessionRepository.findByIdAndUserId(currentSession.getId(), user.getId()))
                .thenReturn(Optional.of(currentSession));
        when(userRepository.findById(user.getId())).thenReturn(Optional.of(user));
        when(deviceSessionRepository.findActiveByUserIdOrderByLastSeenAtDesc(any(), any()))
                .thenReturn(List.of(currentSession, secondDevice, revokedSession, expiredSession));

        List<DeviceSessionResponse> sessions = authService.listActiveSessions(principal);

        assertThat(sessions).hasSize(2);
        assertThat(sessions.get(0).id()).isEqualTo(currentSession.getId());
        assertThat(sessions.get(0).currentSession()).isTrue();
        assertThat(sessions.get(0).deviceLabel()).isEqualTo("Current Chrome");
        assertThat(sessions.get(1).id()).isEqualTo(secondDevice.getId());
        assertThat(sessions.get(1).currentSession()).isFalse();
        assertThat(sessions.get(1).deviceLabel()).isEqualTo("Work Laptop");
    }

    @Test
    void revokesOwnedSessionIdempotentlyInvalidatingRefreshAndBlocksSelfOrCrossUserRevoke() {
        User user = activeUser("alice@example.com", "StrongPass123!");
        DeviceSession currentSession = activeSession(user, "hash-current", null);
        String otherRawRefresh = "other-device-refresh-token";
        String otherRefreshHash = tokenHashService.sha256Hex(otherRawRefresh);
        DeviceSession otherSession = activeSession(user, otherRefreshHash, "prev-other");
        AuthenticatedPrincipal principal = new AuthenticatedPrincipal(user.getId(), currentSession.getId());

        // Self-revocation is blocked with BadRequestException
        when(deviceSessionRepository.findByIdAndUserIdForUpdate(currentSession.getId(), user.getId()))
                .thenReturn(Optional.of(currentSession));
        assertThatThrownBy(() -> authService.revokeSession(principal, currentSession.getId()))
                .isInstanceOf(BadRequestException.class);
        assertThat(currentSession.getRevokedAt()).isNull();

        // Cross-user or nonexistent session returns ResourceNotFoundException
        UUID foreignSessionId = UUID.randomUUID();
        when(deviceSessionRepository.findByIdAndUserIdForUpdate(foreignSessionId, user.getId()))
                .thenReturn(Optional.empty());
        assertThatThrownBy(() -> authService.revokeSession(principal, foreignSessionId))
                .isInstanceOf(ResourceNotFoundException.class);

        // Owned other session revokes cleanly and clears refresh token hashes
        when(deviceSessionRepository.findByIdAndUserIdForUpdate(otherSession.getId(), user.getId()))
                .thenReturn(Optional.of(otherSession));
        when(deviceSessionRepository.save(any(DeviceSession.class))).thenAnswer(inv -> inv.getArgument(0));

        LogoutResponse firstRevoke = authService.revokeSession(principal, otherSession.getId());
        assertThat(firstRevoke.sessionId()).isEqualTo(otherSession.getId());
        assertThat(otherSession.getRevokedAt()).isNotNull();
        assertThat(otherSession.getRevokedReason()).isEqualTo("revoked_by_user");
        assertThat(otherSession.getRefreshTokenHash()).isNull();
        assertThat(otherSession.getPreviousRefreshTokenHash()).isNull();

        // Duplicate/concurrent revoke call returns idempotently without modifying revokedReason
        LogoutResponse duplicateRevoke = authService.revokeSession(principal, otherSession.getId());
        assertThat(duplicateRevoke.sessionId()).isEqualTo(otherSession.getId());
        assertThat(duplicateRevoke.message()).contains("already revoked");
        assertThat(otherSession.getRevokedReason()).isEqualTo("revoked_by_user");

        // Subsequent refresh using the revoked session's refresh token fails with UnauthorizedException
        when(deviceSessionRepository.findByAnyRefreshTokenHashForUpdate(otherRefreshHash))
                .thenReturn(Optional.of(otherSession));
        assertThatThrownBy(() -> authService.refresh(new RefreshTokenRequest(otherRawRefresh)))
                .isInstanceOf(UnauthorizedException.class);
    }

    private User activeUser(String email, String rawPassword) {
        User user = new User();
        user.setId(UUID.randomUUID());
        user.setEmail(email);
        user.setPasswordHash(passwordEncoder.encode(rawPassword));
        user.setDisplayName("Alice");
        user.setActive(true);
        LocalDateTime now = LocalDateTime.now(ZoneOffset.UTC);
        user.setCreatedAt(now);
        user.setUpdatedAt(now);
        return user;
    }

    private DeviceSession activeSession(User user, String currentHash, String previousHash) {
        LocalDateTime now = LocalDateTime.now(ZoneOffset.UTC);
        DeviceSession session = new DeviceSession();
        session.setId(UUID.randomUUID());
        session.setUser(user);
        session.setRefreshTokenHash(currentHash);
        session.setPreviousRefreshTokenHash(previousHash);
        session.setDeviceLabel("Test Device");
        session.setCreatedAt(now.minusHours(1));
        session.setLastSeenAt(now.minusMinutes(5));
        session.setExpiresAt(now.plusDays(30));
        return session;
    }
}

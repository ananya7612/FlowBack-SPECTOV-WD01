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
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.LocalDateTime;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Locale;
import java.util.UUID;

@Service
public class AuthService {

    private static final long DEFAULT_REFRESH_TTL_SECONDS = 2_592_000L;

    private final UserRepository userRepository;
    private final DeviceSessionRepository deviceSessionRepository;
    private final PasswordEncoder passwordEncoder;
    private final JwtService jwtService;
    private final TokenHashService tokenHashService;
    private final long refreshTokenTtlSeconds;

    public AuthService(
            UserRepository userRepository,
            DeviceSessionRepository deviceSessionRepository,
            PasswordEncoder passwordEncoder,
            JwtService jwtService,
            TokenHashService tokenHashService,
            JwtProperties jwtProperties
    ) {
        this.userRepository = userRepository;
        this.deviceSessionRepository = deviceSessionRepository;
        this.passwordEncoder = passwordEncoder;
        this.jwtService = jwtService;
        this.tokenHashService = tokenHashService;
        this.refreshTokenTtlSeconds = jwtProperties.refreshTokenTtlSeconds() > 0
                ? jwtProperties.refreshTokenTtlSeconds()
                : DEFAULT_REFRESH_TTL_SECONDS;
    }

    @Transactional
    public UserResponse register(RegisterRequest request) {
        String normalizedEmail = normalizeEmail(request.email());
        if (userRepository.existsByEmail(normalizedEmail)) {
            throw new DuplicateEmailException("An account with this email already exists");
        }

        LocalDateTime now = LocalDateTime.now(ZoneOffset.UTC);

        User user = new User();
        user.setId(UUID.randomUUID());
        user.setEmail(normalizedEmail);
        user.setPasswordHash(passwordEncoder.encode(request.password()));
        user.setDisplayName(request.displayName().trim());
        user.setActive(true);
        user.setCreatedAt(now);
        user.setUpdatedAt(now);

        try {
            User saved = userRepository.save(user);
            return UserResponse.from(saved);
        } catch (DataIntegrityViolationException ex) {
            throw new DuplicateEmailException("An account with this email already exists");
        }
    }

    @Transactional
    public AuthResponse login(LoginRequest request) {
        String normalizedEmail = normalizeEmail(request.email());
        User user = userRepository.findByEmail(normalizedEmail)
                .orElseThrow(() -> new UnauthorizedException("Invalid email or password"));

        if (!passwordEncoder.matches(request.password(), user.getPasswordHash())) {
            throw new UnauthorizedException("Invalid email or password");
        }

        if (!user.isActive()) {
            throw new UnauthorizedException("User account is inactive");
        }

        LocalDateTime now = LocalDateTime.now(ZoneOffset.UTC);
        String rawRefreshToken = tokenHashService.generateOpaqueToken();
        String refreshTokenHash = tokenHashService.sha256Hex(rawRefreshToken);

        DeviceSession session = new DeviceSession();
        session.setId(UUID.randomUUID());
        session.setUser(user);
        session.setRefreshTokenHash(refreshTokenHash);
        session.setPreviousRefreshTokenHash(null);
        session.setDeviceLabel(normalizeDeviceLabel(request.deviceLabel()));
        session.setLastSeenAt(now);
        session.setCreatedAt(now);
        session.setExpiresAt(now.plusSeconds(refreshTokenTtlSeconds));

        DeviceSession savedSession = deviceSessionRepository.save(session);
        String accessToken = jwtService.generateAccessToken(user.getId(), savedSession.getId());

        return new AuthResponse(
                accessToken,
                rawRefreshToken,
                "Bearer",
                jwtService.getAccessTokenTtlSeconds(),
                savedSession.getId(),
                UserResponse.from(user)
        );
    }

    @Transactional(noRollbackFor = UnauthorizedException.class)
    public AuthResponse refresh(RefreshTokenRequest request) {
        String incomingHash = tokenHashService.sha256Hex(request.refreshToken().trim());
        DeviceSession session = deviceSessionRepository.findByAnyRefreshTokenHashForUpdate(incomingHash)
                .orElseThrow(() -> new UnauthorizedException("Invalid refresh token"));

        LocalDateTime now = LocalDateTime.now(ZoneOffset.UTC);

        if (session.getRevokedAt() != null) {
            throw new UnauthorizedException("Device session has been revoked");
        }

        if (session.getExpiresAt() == null || !session.getExpiresAt().isAfter(now)) {
            revokeSession(session, now, "expired");
            throw new UnauthorizedException("Refresh token has expired");
        }

        if (incomingHash.equals(session.getPreviousRefreshTokenHash())
                && !incomingHash.equals(session.getRefreshTokenHash())) {
            revokeSession(session, now, "refresh_token_reuse");
            throw new UnauthorizedException("Refresh token reuse detected; session revoked");
        }

        User user = session.getUser();
        if (user == null || !user.isActive()) {
            revokeSession(session, now, "user_inactive");
            throw new UnauthorizedException("User account is inactive");
        }

        String newRawRefreshToken = tokenHashService.generateOpaqueToken();
        String newRefreshTokenHash = tokenHashService.sha256Hex(newRawRefreshToken);

        session.setPreviousRefreshTokenHash(incomingHash);
        session.setRefreshTokenHash(newRefreshTokenHash);
        session.setLastSeenAt(now);
        session.setExpiresAt(now.plusSeconds(refreshTokenTtlSeconds));

        DeviceSession savedSession = deviceSessionRepository.save(session);
        String accessToken = jwtService.generateAccessToken(user.getId(), savedSession.getId());

        return new AuthResponse(
                accessToken,
                newRawRefreshToken,
                "Bearer",
                jwtService.getAccessTokenTtlSeconds(),
                savedSession.getId(),
                UserResponse.from(user)
        );
    }

    @Transactional
    public LogoutResponse logout(AuthenticatedPrincipal principal) {
        if (principal == null || principal.userId() == null || principal.deviceSessionId() == null) {
            throw new UnauthorizedException("Authentication is required");
        }

        DeviceSession session = deviceSessionRepository
                .findByIdAndUserId(principal.deviceSessionId(), principal.userId())
                .orElseThrow(() -> new UnauthorizedException("Device session not found"));

        if (session.getRevokedAt() == null) {
            revokeSession(session, LocalDateTime.now(ZoneOffset.UTC), "logout");
        }

        return new LogoutResponse("Logged out successfully", session.getId());
    }

    @Transactional(readOnly = true)
    public UserResponse getCurrentUser(AuthenticatedPrincipal principal) {
        if (principal == null || principal.userId() == null || principal.deviceSessionId() == null) {
            throw new UnauthorizedException("Authentication is required");
        }

        DeviceSession session = deviceSessionRepository
                .findByIdAndUserId(principal.deviceSessionId(), principal.userId())
                .orElseThrow(() -> new UnauthorizedException("Device session is invalid"));

        LocalDateTime now = LocalDateTime.now(ZoneOffset.UTC);
        if (session.getRevokedAt() != null || session.getExpiresAt() == null || !session.getExpiresAt().isAfter(now)) {
            throw new UnauthorizedException("Device session has expired or been revoked");
        }

        User user = userRepository.findById(principal.userId())
                .orElseThrow(() -> new UnauthorizedException("User account not found"));

        if (!user.isActive()) {
            throw new UnauthorizedException("User account is inactive");
        }

        return UserResponse.from(user);
    }

    @Transactional(readOnly = true)
    public List<DeviceSessionResponse> listActiveSessions(AuthenticatedPrincipal principal) {
        if (principal == null || principal.userId() == null || principal.deviceSessionId() == null) {
            throw new UnauthorizedException("Authentication is required");
        }

        DeviceSession current = deviceSessionRepository
                .findByIdAndUserId(principal.deviceSessionId(), principal.userId())
                .orElseThrow(() -> new UnauthorizedException("Device session is invalid"));

        LocalDateTime now = LocalDateTime.now(ZoneOffset.UTC);
        if (current.getRevokedAt() != null || current.getExpiresAt() == null || !current.getExpiresAt().isAfter(now)) {
            throw new UnauthorizedException("Device session has expired or been revoked");
        }

        User user = userRepository.findById(principal.userId())
                .orElseThrow(() -> new UnauthorizedException("User account not found"));

        if (!user.isActive()) {
            throw new UnauthorizedException("User account is inactive");
        }

        return deviceSessionRepository
                .findActiveByUserIdOrderByLastSeenAtDesc(principal.userId(), now)
                .stream()
                .filter(session -> session.getRevokedAt() == null
                        && session.getExpiresAt() != null
                        && session.getExpiresAt().isAfter(now))
                .map(session -> DeviceSessionResponse.from(session, principal.deviceSessionId()))
                .toList();
    }

    @Transactional
    public LogoutResponse revokeSession(AuthenticatedPrincipal principal, UUID targetSessionId) {
        if (principal == null || principal.userId() == null || principal.deviceSessionId() == null) {
            throw new UnauthorizedException("Authentication is required");
        }
        if (targetSessionId == null) {
            throw new BadRequestException("Session ID is required");
        }

        DeviceSession targetSession = deviceSessionRepository
                .findByIdAndUserIdForUpdate(targetSessionId, principal.userId())
                .orElseThrow(() -> new ResourceNotFoundException("Device session not found"));

        if (targetSession.getId().equals(principal.deviceSessionId())) {
            throw new BadRequestException("Cannot revoke the current active session; use logout instead");
        }

        if (targetSession.getRevokedAt() != null) {
            return new LogoutResponse("Device session already revoked", targetSession.getId());
        }

        revokeSession(targetSession, LocalDateTime.now(ZoneOffset.UTC), "revoked_by_user");
        return new LogoutResponse("Device session revoked", targetSession.getId());
    }

    private void revokeSession(DeviceSession session, LocalDateTime when, String reason) {
        session.setRevokedAt(when);
        session.setRevokedReason(reason);
        session.setRefreshTokenHash(null);
        session.setPreviousRefreshTokenHash(null);
        deviceSessionRepository.save(session);
    }

    private static String normalizeEmail(String email) {
        return email.trim().toLowerCase(Locale.ROOT);
    }

    private static String normalizeDeviceLabel(String deviceLabel) {
        if (deviceLabel == null) {
            return null;
        }
        String trimmed = deviceLabel.trim();
        return trimmed.isEmpty() ? null : trimmed;
    }
}

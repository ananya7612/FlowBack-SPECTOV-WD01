package com.flowback.security;

import io.jsonwebtoken.Claims;
import io.jsonwebtoken.JwtException;
import io.jsonwebtoken.Jwts;
import io.jsonwebtoken.io.Decoders;
import io.jsonwebtoken.security.Keys;
import org.springframework.stereotype.Service;

import javax.crypto.SecretKey;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.Date;
import java.util.UUID;

@Service
public class JwtService {

    private static final String SESSION_ID_CLAIM = "sid";
    private static final int MIN_KEY_BYTES = 32;

    private final SecretKey signingKey;
    private final String issuer;
    private final long accessTokenTtlSeconds;

    public JwtService(JwtProperties properties) {
        this.signingKey = resolveSigningKey(properties.secret());
        this.issuer = (properties.issuer() == null || properties.issuer().isBlank())
                ? "flowback-api"
                : properties.issuer();
        this.accessTokenTtlSeconds = properties.accessTokenTtlSeconds() > 0
                ? properties.accessTokenTtlSeconds()
                : 900L;
    }

    public String generateAccessToken(UUID userId, UUID deviceSessionId) {
        Instant now = Instant.now();
        Instant expiresAt = now.plusSeconds(accessTokenTtlSeconds);

        return Jwts.builder()
                .subject(userId.toString())
                .issuer(issuer)
                .claim(SESSION_ID_CLAIM, deviceSessionId.toString())
                .issuedAt(Date.from(now))
                .expiration(Date.from(expiresAt))
                .signWith(signingKey, Jwts.SIG.HS256)
                .compact();
    }

    public AuthenticatedPrincipal parseAndValidate(String token) {
        try {
            Claims claims = Jwts.parser()
                    .verifyWith(signingKey)
                    .requireIssuer(issuer)
                    .build()
                    .parseSignedClaims(token)
                    .getPayload();

            String subject = claims.getSubject();
            String sessionIdClaim = claims.get(SESSION_ID_CLAIM, String.class);
            if (subject == null || sessionIdClaim == null) {
                throw new JwtException("Missing required JWT subject or session claim");
            }

            UUID userId = UUID.fromString(subject);
            UUID sessionId = UUID.fromString(sessionIdClaim);
            return new AuthenticatedPrincipal(userId, sessionId);
        } catch (IllegalArgumentException ex) {
            throw new JwtException("Invalid UUID claim in JWT", ex);
        }
    }

    public long getAccessTokenTtlSeconds() {
        return accessTokenTtlSeconds;
    }

    private static SecretKey resolveSigningKey(String configuredSecret) {
        if (configuredSecret == null || configuredSecret.isBlank()) {
            throw new IllegalStateException(
                    "FLOWBACK_JWT_SECRET must be configured with at least 32 bytes (256 bits) for HS256 signing."
            );
        }

        byte[] keyBytes;
        try {
            byte[] decoded = Decoders.BASE64.decode(configuredSecret.trim());
            keyBytes = decoded.length >= MIN_KEY_BYTES
                    ? decoded
                    : configuredSecret.getBytes(StandardCharsets.UTF_8);
        } catch (RuntimeException ex) {
            keyBytes = configuredSecret.getBytes(StandardCharsets.UTF_8);
        }

        if (keyBytes.length < MIN_KEY_BYTES) {
            throw new IllegalStateException(
                    "FLOWBACK_JWT_SECRET is too short; at least 32 bytes (256 bits) are required for HS256."
            );
        }

        return Keys.hmacShaKeyFor(keyBytes);
    }
}

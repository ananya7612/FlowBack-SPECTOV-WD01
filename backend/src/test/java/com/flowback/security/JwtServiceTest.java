package com.flowback.security;

import io.jsonwebtoken.JwtException;
import io.jsonwebtoken.Jwts;
import io.jsonwebtoken.security.Keys;
import org.junit.jupiter.api.Test;

import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.Date;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

class JwtServiceTest {

    private static final String TEST_SECRET = "test-only-256-bit-secret-key-0123456789abcdef";

    @Test
    void generatesAndValidatesAccessTokenWithoutSensitiveClaims() {
        JwtService jwtService = new JwtService(new JwtProperties(TEST_SECRET, "flowback-api", 900, 2592000));
        UUID userId = UUID.randomUUID();
        UUID sessionId = UUID.randomUUID();

        String token = jwtService.generateAccessToken(userId, sessionId);
        AuthenticatedPrincipal principal = jwtService.parseAndValidate(token);

        assertThat(principal.userId()).isEqualTo(userId);
        assertThat(principal.deviceSessionId()).isEqualTo(sessionId);

        var claims = Jwts.parser()
                .verifyWith(Keys.hmacShaKeyFor(TEST_SECRET.getBytes(StandardCharsets.UTF_8)))
                .build()
                .parseSignedClaims(token)
                .getPayload();
        assertThat(claims.getSubject()).isEqualTo(userId.toString());
        assertThat(claims.getIssuer()).isEqualTo("flowback-api");
        assertThat(claims.getIssuedAt()).isNotNull();
        assertThat(claims.getExpiration()).isAfter(claims.getIssuedAt());
        assertThat(claims).doesNotContainKeys("email", "password", "passwordHash", "displayName");
    }

    @Test
    void rejectsExpiredOrWrongIssuerOrTamperedTokens() {
        JwtService jwtService = new JwtService(new JwtProperties(TEST_SECRET, "flowback-api", 900, 2592000));
        UUID userId = UUID.randomUUID();
        UUID sessionId = UUID.randomUUID();

        String expiredToken = Jwts.builder()
                .subject(userId.toString())
                .issuer("flowback-api")
                .claim("sid", sessionId.toString())
                .issuedAt(Date.from(Instant.now().minusSeconds(3600)))
                .expiration(Date.from(Instant.now().minusSeconds(60)))
                .signWith(Keys.hmacShaKeyFor(TEST_SECRET.getBytes(StandardCharsets.UTF_8)), Jwts.SIG.HS256)
                .compact();

        assertThatThrownBy(() -> jwtService.parseAndValidate(expiredToken))
                .isInstanceOf(JwtException.class);

        String wrongIssuerToken = new JwtService(new JwtProperties(TEST_SECRET, "other-issuer", 900, 2592000))
                .generateAccessToken(userId, sessionId);

        assertThatThrownBy(() -> jwtService.parseAndValidate(wrongIssuerToken))
                .isInstanceOf(JwtException.class);

        String validToken = jwtService.generateAccessToken(userId, sessionId);
        String tamperedToken = validToken.substring(0, validToken.length() - 2) + "xx";
        assertThatThrownBy(() -> jwtService.parseAndValidate(tamperedToken))
                .isInstanceOf(JwtException.class);
    }

    @Test
    void rejectsMissingOrShortSigningSecret() {
        assertThatThrownBy(() -> new JwtService(new JwtProperties("", "flowback-api", 900, 2592000)))
                .isInstanceOf(IllegalStateException.class);
        assertThatThrownBy(() -> new JwtService(new JwtProperties("too-short", "flowback-api", 900, 2592000)))
                .isInstanceOf(IllegalStateException.class);
    }
}

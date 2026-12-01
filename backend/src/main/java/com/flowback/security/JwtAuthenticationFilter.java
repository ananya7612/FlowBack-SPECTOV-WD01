package com.flowback.security;

import com.flowback.entity.DeviceSession;
import com.flowback.repository.DeviceSessionRepository;
import io.jsonwebtoken.JwtException;
import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import org.springframework.http.HttpHeaders;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.authority.SimpleGrantedAuthority;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.security.web.authentication.WebAuthenticationDetailsSource;
import org.springframework.stereotype.Component;
import org.springframework.web.filter.OncePerRequestFilter;

import java.io.IOException;
import java.time.LocalDateTime;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Optional;

@Component
public class JwtAuthenticationFilter extends OncePerRequestFilter {

    private static final String BEARER_PREFIX = "Bearer ";

    private final JwtService jwtService;
    private final DeviceSessionRepository deviceSessionRepository;

    public JwtAuthenticationFilter(
            JwtService jwtService,
            DeviceSessionRepository deviceSessionRepository
    ) {
        this.jwtService = jwtService;
        this.deviceSessionRepository = deviceSessionRepository;
    }

    @Override
    protected void doFilterInternal(
            HttpServletRequest request,
            HttpServletResponse response,
            FilterChain filterChain
    ) throws ServletException, IOException {
        String authHeader = request.getHeader(HttpHeaders.AUTHORIZATION);

        if (authHeader != null && authHeader.startsWith(BEARER_PREFIX)) {
            String token = authHeader.substring(BEARER_PREFIX.length()).trim();
            if (!token.isEmpty()) {
                try {
                    AuthenticatedPrincipal principal = jwtService.parseAndValidate(token);
                    if (isSessionAndUserActive(principal)) {
                        UsernamePasswordAuthenticationToken authentication =
                                new UsernamePasswordAuthenticationToken(
                                        principal,
                                        null,
                                        List.of(new SimpleGrantedAuthority("ROLE_USER"))
                                );
                        authentication.setDetails(new WebAuthenticationDetailsSource().buildDetails(request));
                        SecurityContextHolder.getContext().setAuthentication(authentication);
                    } else {
                        SecurityContextHolder.clearContext();
                    }
                } catch (JwtException ex) {
                    SecurityContextHolder.clearContext();
                }
            }
        }

        filterChain.doFilter(request, response);
    }

    private boolean isSessionAndUserActive(AuthenticatedPrincipal principal) {
        Optional<DeviceSession> sessionOpt = deviceSessionRepository.findByIdAndUserIdWithUser(
                principal.deviceSessionId(),
                principal.userId()
        );
        if (sessionOpt.isEmpty()) {
            return false;
        }

        DeviceSession session = sessionOpt.get();
        LocalDateTime now = LocalDateTime.now(ZoneOffset.UTC);

        if (session.getRevokedAt() != null) {
            return false;
        }
        if (session.getExpiresAt() == null || !session.getExpiresAt().isAfter(now)) {
            return false;
        }
        return session.getUser() != null && session.getUser().isActive();
    }
}

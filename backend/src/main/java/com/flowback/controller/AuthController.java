package com.flowback.controller;

import com.flowback.dto.auth.AuthResponse;
import com.flowback.dto.auth.DeviceSessionResponse;
import com.flowback.dto.auth.LoginRequest;
import com.flowback.dto.auth.LogoutResponse;
import com.flowback.dto.auth.RefreshTokenRequest;
import com.flowback.dto.auth.RegisterRequest;
import com.flowback.dto.auth.UserResponse;
import com.flowback.security.AuthenticatedPrincipal;
import com.flowback.service.AuthService;
import jakarta.validation.Valid;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.util.List;
import java.util.UUID;

@RestController
@RequestMapping("/api/v1/auth")
public class AuthController {

    private final AuthService authService;

    public AuthController(AuthService authService) {
        this.authService = authService;
    }

    @PostMapping("/register")
    public ResponseEntity<UserResponse> register(@Valid @RequestBody RegisterRequest request) {
        return ResponseEntity.status(HttpStatus.CREATED).body(authService.register(request));
    }

    @PostMapping("/login")
    public ResponseEntity<AuthResponse> login(@Valid @RequestBody LoginRequest request) {
        return ResponseEntity.ok(authService.login(request));
    }

    @PostMapping("/refresh")
    public ResponseEntity<AuthResponse> refresh(@Valid @RequestBody RefreshTokenRequest request) {
        return ResponseEntity.ok(authService.refresh(request));
    }

    @PostMapping("/logout")
    public ResponseEntity<LogoutResponse> logout(
            @AuthenticationPrincipal AuthenticatedPrincipal principal
    ) {
        return ResponseEntity.ok(authService.logout(principal));
    }

    @GetMapping("/me")
    public ResponseEntity<UserResponse> me(
            @AuthenticationPrincipal AuthenticatedPrincipal principal
    ) {
        return ResponseEntity.ok(authService.getCurrentUser(principal));
    }

    @GetMapping("/sessions")
    public ResponseEntity<List<DeviceSessionResponse>> listSessions(
            @AuthenticationPrincipal AuthenticatedPrincipal principal
    ) {
        return ResponseEntity.ok(authService.listActiveSessions(principal));
    }

    @DeleteMapping("/sessions/{sessionId}")
    public ResponseEntity<LogoutResponse> revokeSession(
            @AuthenticationPrincipal AuthenticatedPrincipal principal,
            @PathVariable UUID sessionId
    ) {
        return ResponseEntity.ok(authService.revokeSession(principal, sessionId));
    }
}

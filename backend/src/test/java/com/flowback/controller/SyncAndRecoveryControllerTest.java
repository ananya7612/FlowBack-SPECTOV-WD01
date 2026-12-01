package com.flowback.controller;

import com.flowback.config.SecurityConfig;
import com.flowback.dto.conflict.ConflictResponse;
import com.flowback.dto.recovery.RecoveryEventResponse;
import com.flowback.dto.snapshot.WorkspaceSnapshotResponse;
import com.flowback.dto.sync.SyncResponse;
import com.flowback.dto.workspace.PagedResponse;
import com.flowback.entity.DeviceSession;
import com.flowback.entity.User;
import com.flowback.exception.ConflictException;
import com.flowback.repository.DeviceSessionRepository;
import com.flowback.security.AuthenticatedPrincipal;
import com.flowback.security.JwtAuthenticationFilter;
import com.flowback.security.JwtService;
import com.flowback.security.RestAccessDeniedHandler;
import com.flowback.security.RestAuthenticationEntryPoint;
import com.flowback.service.ConflictService;
import com.flowback.service.RecoveryEventService;
import com.flowback.service.SyncService;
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
import tools.jackson.databind.ObjectMapper;

import java.time.LocalDateTime;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

@WebMvcTest({SyncController.class, ConflictController.class, RecoveryEventController.class})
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
class SyncAndRecoveryControllerTest {

    @Autowired
    private MockMvc mockMvc;

    @Autowired
    private JwtService jwtService;

    @Autowired
    private ObjectMapper objectMapper;

    @MockitoBean
    private SyncService syncService;

    @MockitoBean
    private ConflictService conflictService;

    @MockitoBean
    private RecoveryEventService recoveryEventService;

    @MockitoBean
    private DeviceSessionRepository deviceSessionRepository;

    @Test
    void syncReturns200OnSuccessAnd409OnStaleConflictAnd401WithoutAuth() throws Exception {
        UUID userId = UUID.randomUUID();
        UUID sessionId = UUID.randomUUID();
        UUID workspaceId = UUID.randomUUID();
        UUID syncOpId = UUID.randomUUID();
        UUID snapshotId = UUID.randomUUID();
        UUID conflictId = UUID.randomUUID();

        // Unauthenticated -> 401
        mockMvc.perform(post("/api/v1/workspaces/" + workspaceId + "/sync")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{}"))
                .andExpect(status().isUnauthorized());

        String jwt = jwtService.generateAccessToken(userId, sessionId);
        stubActiveDeviceSession(userId, sessionId);
        AuthenticatedPrincipal principal = new AuthenticatedPrincipal(userId, sessionId);
        LocalDateTime now = LocalDateTime.of(2026, 12, 1, 22, 0);

        SyncResponse success = new SyncResponse(
                syncOpId,
                workspaceId,
                "key-1",
                "SUCCESS",
                200,
                1,
                5,
                2,
                1,
                snapshotId,
                new WorkspaceSnapshotResponse(
                        snapshotId,
                        workspaceId,
                        2,
                        1,
                        objectMapper.readTree("{\"dashboard\":\"business-analyst\"}"),
                        "sync",
                        userId,
                        sessionId,
                        now
                ),
                null,
                now
        );

        when(syncService.synchronize(eq(principal), eq(workspaceId), any())).thenReturn(success);

        mockMvc.perform(post("/api/v1/workspaces/" + workspaceId + "/sync")
                        .header(HttpHeaders.AUTHORIZATION, "Bearer " + jwt)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {
                                  "idempotencyKey": "key-1",
                                  "baseServerVersion": 1,
                                  "localRevision": 5,
                                  "schemaVersion": 1,
                                  "snapshotJson": { "dashboard": "business-analyst" }
                                }
                                """))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.outcome").value("SUCCESS"))
                .andExpect(jsonPath("$.resultingServerVersion").value(2));

        // Stale conflict -> HTTP 409 with structured SyncResponse
        ConflictResponse conflictDto = new ConflictResponse(
                conflictId,
                workspaceId,
                syncOpId,
                1,
                3,
                snapshotId,
                objectMapper.readTree("{\"notes\":\"server\"}"),
                objectMapper.readTree("{\"notes\":\"client\"}"),
                "OPEN",
                null,
                null,
                null,
                now,
                null
        );
        SyncResponse conflictResponse = new SyncResponse(
                syncOpId, workspaceId, "key-2", "CONFLICT", 409,
                1, 6, 3, 1, snapshotId, null, conflictDto, now
        );
        when(syncService.synchronize(eq(principal), eq(workspaceId), any())).thenReturn(conflictResponse);

        mockMvc.perform(post("/api/v1/workspaces/" + workspaceId + "/sync")
                        .header(HttpHeaders.AUTHORIZATION, "Bearer " + jwt)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {
                                  "idempotencyKey": "key-2",
                                  "baseServerVersion": 1,
                                  "localRevision": 6,
                                  "schemaVersion": 1,
                                  "snapshotJson": { "notes": "client" }
                                }
                                """))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.outcome").value("CONFLICT"))
                .andExpect(jsonPath("$.conflict.id").value(conflictId.toString()))
                .andExpect(jsonPath("$.conflict.status").value("OPEN"));

        // Reused idempotency key with different payload -> 409 ApiErrorResponse
        when(syncService.synchronize(eq(principal), eq(workspaceId), any()))
                .thenThrow(new ConflictException("Idempotency key was already used with a different sync payload"));

        mockMvc.perform(post("/api/v1/workspaces/" + workspaceId + "/sync")
                        .header(HttpHeaders.AUTHORIZATION, "Bearer " + jwt)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {
                                  "idempotencyKey": "key-1",
                                  "baseServerVersion": 1,
                                  "localRevision": 99,
                                  "schemaVersion": 1,
                                  "snapshotJson": { "notes": "different" }
                                }
                                """))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.status").value(409));
    }

    @Test
    void conflictsAndRecoveryEventsEndpointsEnforcePermissionsAndValidation() throws Exception {
        UUID userId = UUID.randomUUID();
        UUID sessionId = UUID.randomUUID();
        UUID workspaceId = UUID.randomUUID();
        UUID conflictId = UUID.randomUUID();
        UUID eventId = UUID.randomUUID();
        String jwt = jwtService.generateAccessToken(userId, sessionId);
        stubActiveDeviceSession(userId, sessionId);
        AuthenticatedPrincipal principal = new AuthenticatedPrincipal(userId, sessionId);
        LocalDateTime now = LocalDateTime.of(2026, 12, 1, 22, 0);

        ConflictResponse resolvedDto = new ConflictResponse(
                conflictId,
                workspaceId,
                UUID.randomUUID(),
                1,
                2,
                UUID.randomUUID(),
                objectMapper.readTree("{\"notes\":\"server\"}"),
                objectMapper.readTree("{\"notes\":\"client\"}"),
                "RESOLVED",
                "KEEP_CLIENT",
                UUID.randomUUID(),
                userId,
                now,
                now
        );

        when(conflictService.listConflicts(principal, workspaceId, "OPEN", 0, 20))
                .thenReturn(new PagedResponse<>(List.of(resolvedDto), 0, 20, 1, 1));
        mockMvc.perform(get("/api/v1/workspaces/" + workspaceId + "/conflicts?status=OPEN")
                        .header(HttpHeaders.AUTHORIZATION, "Bearer " + jwt))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.content[0].id").value(conflictId.toString()));

        when(conflictService.getConflict(principal, workspaceId, conflictId)).thenReturn(resolvedDto);
        mockMvc.perform(get("/api/v1/workspaces/" + workspaceId + "/conflicts/" + conflictId)
                        .header(HttpHeaders.AUTHORIZATION, "Bearer " + jwt))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.id").value(conflictId.toString()));

        when(conflictService.resolveConflict(eq(principal), eq(workspaceId), eq(conflictId), any()))
                .thenReturn(resolvedDto);
        mockMvc.perform(post("/api/v1/workspaces/" + workspaceId + "/conflicts/" + conflictId + "/resolve")
                        .header(HttpHeaders.AUTHORIZATION, "Bearer " + jwt)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"strategy\":\"KEEP_CLIENT\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("RESOLVED"))
                .andExpect(jsonPath("$.resolutionStrategy").value("KEEP_CLIENT"));

        // VIEWER cannot resolve -> 403
        when(conflictService.resolveConflict(eq(principal), eq(workspaceId), eq(conflictId), any()))
                .thenThrow(new AccessDeniedException("Only workspace OWNER or EDITOR can resolve conflicts"));
        mockMvc.perform(post("/api/v1/workspaces/" + workspaceId + "/conflicts/" + conflictId + "/resolve")
                        .header(HttpHeaders.AUTHORIZATION, "Bearer " + jwt)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"strategy\":\"KEEP_SERVER\"}"))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.status").value(403));

        // Recovery events
        RecoveryEventResponse eventDto = new RecoveryEventResponse(
                eventId,
                workspaceId,
                userId,
                sessionId,
                "CONFLICT_RESOLVED",
                null,
                resolvedDto.resolvedSnapshotId(),
                objectMapper.readTree("{\"strategy\":\"KEEP_CLIENT\"}"),
                now
        );
        when(recoveryEventService.listRecoveryEvents(principal, workspaceId, 0, 20))
                .thenReturn(new PagedResponse<>(List.of(eventDto), 0, 20, 1, 1));
        mockMvc.perform(get("/api/v1/workspaces/" + workspaceId + "/recovery-events?page=0&size=20")
                        .header(HttpHeaders.AUTHORIZATION, "Bearer " + jwt))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.content[0].eventType").value("CONFLICT_RESOLVED"));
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

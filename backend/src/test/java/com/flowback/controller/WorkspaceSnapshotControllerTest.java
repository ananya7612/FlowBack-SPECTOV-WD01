package com.flowback.controller;

import com.flowback.config.SecurityConfig;
import com.flowback.dto.snapshot.WorkspaceSnapshotResponse;
import com.flowback.dto.workspace.PagedResponse;
import com.flowback.entity.DeviceSession;
import com.flowback.entity.User;
import com.flowback.exception.BadRequestException;
import com.flowback.exception.ResourceNotFoundException;
import com.flowback.repository.DeviceSessionRepository;
import com.flowback.security.AuthenticatedPrincipal;
import com.flowback.security.JwtAuthenticationFilter;
import com.flowback.security.JwtService;
import com.flowback.security.RestAccessDeniedHandler;
import com.flowback.security.RestAuthenticationEntryPoint;
import com.flowback.service.WorkspaceSnapshotService;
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

@WebMvcTest(WorkspaceSnapshotController.class)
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
class WorkspaceSnapshotControllerTest {

    @Autowired
    private MockMvc mockMvc;

    @Autowired
    private JwtService jwtService;

    @Autowired
    private ObjectMapper objectMapper;

    @MockitoBean
    private WorkspaceSnapshotService snapshotService;

    @MockitoBean
    private DeviceSessionRepository deviceSessionRepository;

    @Test
    void rejectsUnauthenticatedAndRevokedDeviceSessions() throws Exception {
        UUID userId = UUID.randomUUID();
        UUID sessionId = UUID.randomUUID();
        UUID workspaceId = UUID.randomUUID();
        String jwt = jwtService.generateAccessToken(userId, sessionId);

        mockMvc.perform(get("/api/v1/workspaces/" + workspaceId + "/snapshots"))
                .andExpect(status().isUnauthorized());

        User user = new User();
        user.setId(userId);
        user.setActive(true);

        DeviceSession revoked = new DeviceSession();
        revoked.setId(sessionId);
        revoked.setUser(user);
        revoked.setExpiresAt(LocalDateTime.now(ZoneOffset.UTC).plusDays(7));
        revoked.setRevokedAt(LocalDateTime.now(ZoneOffset.UTC).minusMinutes(2));
        when(deviceSessionRepository.findByIdAndUserIdWithUser(sessionId, userId))
                .thenReturn(Optional.of(revoked));

        mockMvc.perform(post("/api/v1/workspaces/" + workspaceId + "/snapshots")
                        .header(HttpHeaders.AUTHORIZATION, "Bearer " + jwt)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"snapshotJson\":{\"notes\":\"blocked\"}}"))
                .andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.status").value(401));
    }

    @Test
    void createsListsAndRetrievesSnapshotsByLatestIdAndVersion() throws Exception {
        UUID userId = UUID.randomUUID();
        UUID sessionId = UUID.randomUUID();
        UUID workspaceId = UUID.randomUUID();
        UUID snapshotId = UUID.randomUUID();
        String jwt = jwtService.generateAccessToken(userId, sessionId);
        stubActiveDeviceSession(userId, sessionId);

        AuthenticatedPrincipal principal = new AuthenticatedPrincipal(userId, sessionId);
        LocalDateTime now = LocalDateTime.of(2026, 12, 1, 14, 0);
        WorkspaceSnapshotResponse dto = new WorkspaceSnapshotResponse(
                snapshotId,
                workspaceId,
                1,
                1,
                objectMapper.readTree("{\"period\":\"6\",\"notes\":\"Snapshot 1\",\"scrollY\":120}"),
                "manual",
                userId,
                sessionId,
                now
        );

        when(snapshotService.createSnapshot(eq(principal), eq(workspaceId), any())).thenReturn(dto);
        mockMvc.perform(post("/api/v1/workspaces/" + workspaceId + "/snapshots")
                        .header(HttpHeaders.AUTHORIZATION, "Bearer " + jwt)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {
                                  "snapshotJson": {
                                    "period": "6",
                                    "notes": "Snapshot 1",
                                    "scrollY": 120
                                  },
                                  "reason": "manual"
                                }
                                """))
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.id").value(snapshotId.toString()))
                .andExpect(jsonPath("$.serverVersion").value(1))
                .andExpect(jsonPath("$.snapshotJson.notes").value("Snapshot 1"));

        when(snapshotService.listSnapshots(principal, workspaceId, 0, 20))
                .thenReturn(new PagedResponse<>(List.of(dto), 0, 20, 1, 1));
        mockMvc.perform(get("/api/v1/workspaces/" + workspaceId + "/snapshots")
                        .header(HttpHeaders.AUTHORIZATION, "Bearer " + jwt))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.content[0].id").value(snapshotId.toString()));

        when(snapshotService.getLatestSnapshot(principal, workspaceId)).thenReturn(dto);
        mockMvc.perform(get("/api/v1/workspaces/" + workspaceId + "/snapshots/latest")
                        .header(HttpHeaders.AUTHORIZATION, "Bearer " + jwt))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.serverVersion").value(1));

        when(snapshotService.getSnapshotById(principal, workspaceId, snapshotId)).thenReturn(dto);
        mockMvc.perform(get("/api/v1/workspaces/" + workspaceId + "/snapshots/" + snapshotId)
                        .header(HttpHeaders.AUTHORIZATION, "Bearer " + jwt))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.id").value(snapshotId.toString()));

        when(snapshotService.getSnapshotByVersion(principal, workspaceId, 1)).thenReturn(dto);
        mockMvc.perform(get("/api/v1/workspaces/" + workspaceId + "/snapshots/version/1")
                        .header(HttpHeaders.AUTHORIZATION, "Bearer " + jwt))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.serverVersion").value(1));
    }

    @Test
    void handlesInvalidPayloadsForbiddenViewersAndMissingSnapshots() throws Exception {
        UUID userId = UUID.randomUUID();
        UUID sessionId = UUID.randomUUID();
        UUID workspaceId = UUID.randomUUID();
        UUID snapshotId = UUID.randomUUID();
        String jwt = jwtService.generateAccessToken(userId, sessionId);
        stubActiveDeviceSession(userId, sessionId);

        // 400 missing snapshotJson
        mockMvc.perform(post("/api/v1/workspaces/" + workspaceId + "/snapshots")
                        .header(HttpHeaders.AUTHORIZATION, "Bearer " + jwt)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"reason\":\"manual\"}"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.status").value(400));

        // 400 non-object snapshotJson
        when(snapshotService.createSnapshot(any(), eq(workspaceId), any()))
                .thenThrow(new BadRequestException("snapshotJson must be a valid JSON object"));
        mockMvc.perform(post("/api/v1/workspaces/" + workspaceId + "/snapshots")
                        .header(HttpHeaders.AUTHORIZATION, "Bearer " + jwt)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"snapshotJson\":\"bad\"}"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.status").value(400));

        // 403 viewer forbidden
        when(snapshotService.createSnapshot(any(), eq(workspaceId), any()))
                .thenThrow(new AccessDeniedException("Only workspace OWNER or EDITOR can create snapshots"));
        mockMvc.perform(post("/api/v1/workspaces/" + workspaceId + "/snapshots")
                        .header(HttpHeaders.AUTHORIZATION, "Bearer " + jwt)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"snapshotJson\":{\"notes\":\"x\"}}"))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.status").value(403));

        // 404 missing snapshot or workspace
        when(snapshotService.getSnapshotById(any(), eq(workspaceId), eq(snapshotId)))
                .thenThrow(new ResourceNotFoundException("Snapshot not found in this workspace"));
        mockMvc.perform(get("/api/v1/workspaces/" + workspaceId + "/snapshots/" + snapshotId)
                        .header(HttpHeaders.AUTHORIZATION, "Bearer " + jwt))
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.status").value(404));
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

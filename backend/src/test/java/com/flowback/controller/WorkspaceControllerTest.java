package com.flowback.controller;

import com.flowback.config.SecurityConfig;
import com.flowback.dto.workspace.PagedResponse;
import com.flowback.dto.workspace.WorkspaceResponse;
import com.flowback.entity.DeviceSession;
import com.flowback.entity.User;
import com.flowback.exception.ResourceNotFoundException;
import com.flowback.repository.DeviceSessionRepository;
import com.flowback.security.AuthenticatedPrincipal;
import com.flowback.security.JwtAuthenticationFilter;
import com.flowback.security.JwtService;
import com.flowback.security.RestAccessDeniedHandler;
import com.flowback.security.RestAuthenticationEntryPoint;
import com.flowback.service.WorkspaceService;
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
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doNothing;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

@WebMvcTest(WorkspaceController.class)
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
class WorkspaceControllerTest {

    @Autowired
    private MockMvc mockMvc;

    @Autowired
    private JwtService jwtService;

    @MockitoBean
    private WorkspaceService workspaceService;

    @MockitoBean
    private DeviceSessionRepository deviceSessionRepository;

    @Test
    void rejectsUnauthenticatedAndRevokedSessionRequestsWith401() throws Exception {
        UUID userId = UUID.randomUUID();
        UUID sessionId = UUID.randomUUID();
        UUID workspaceId = UUID.randomUUID();
        String jwt = jwtService.generateAccessToken(userId, sessionId);

        mockMvc.perform(get("/api/v1/workspaces"))
                .andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.status").value(401));

        mockMvc.perform(post("/api/v1/workspaces")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"Test\"}"))
                .andExpect(status().isUnauthorized());

        mockMvc.perform(get("/api/v1/workspaces/" + workspaceId))
                .andExpect(status().isUnauthorized());

        // Revoked device session with valid JWT -> 401
        User user = new User();
        user.setId(userId);
        user.setActive(true);

        DeviceSession revoked = new DeviceSession();
        revoked.setId(sessionId);
        revoked.setUser(user);
        revoked.setExpiresAt(LocalDateTime.now(ZoneOffset.UTC).plusDays(7));
        revoked.setRevokedAt(LocalDateTime.now(ZoneOffset.UTC).minusMinutes(1));
        revoked.setRevokedReason("logout");
        when(deviceSessionRepository.findByIdAndUserIdWithUser(sessionId, userId))
                .thenReturn(Optional.of(revoked));

        mockMvc.perform(get("/api/v1/workspaces")
                        .header(HttpHeaders.AUTHORIZATION, "Bearer " + jwt))
                .andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.status").value(401));
    }

    @Test
    void createsListsGetsUpdatesAndDeletesWorkspacesWithValidJwt() throws Exception {
        UUID userId = UUID.randomUUID();
        UUID sessionId = UUID.randomUUID();
        UUID workspaceId = UUID.randomUUID();
        String jwt = jwtService.generateAccessToken(userId, sessionId);
        stubActiveDeviceSession(userId, sessionId);
        AuthenticatedPrincipal principal = new AuthenticatedPrincipal(userId, sessionId);
        LocalDateTime now = LocalDateTime.of(2026, 12, 1, 12, 0);

        WorkspaceResponse created = new WorkspaceResponse(
                workspaceId, "Sales Analysis", "dash-1", "sales-analysis", 0, 1, "OWNER", now, now
        );
        when(workspaceService.createWorkspace(eq(principal), any())).thenReturn(created);

        mockMvc.perform(post("/api/v1/workspaces")
                        .header(HttpHeaders.AUTHORIZATION, "Bearer " + jwt)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {
                                  "name": "Sales Analysis",
                                  "dashboardId": "dash-1",
                                  "clientSlug": "sales-analysis"
                                }
                                """))
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.id").value(workspaceId.toString()))
                .andExpect(jsonPath("$.role").value("OWNER"));

        when(workspaceService.listWorkspaces(principal, 0, 20)).thenReturn(
                new PagedResponse<>(List.of(created), 0, 20, 1, 1)
        );
        mockMvc.perform(get("/api/v1/workspaces")
                        .header(HttpHeaders.AUTHORIZATION, "Bearer " + jwt))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.content[0].id").value(workspaceId.toString()))
                .andExpect(jsonPath("$.totalElements").value(1));

        when(workspaceService.getWorkspace(principal, workspaceId)).thenReturn(created);
        mockMvc.perform(get("/api/v1/workspaces/" + workspaceId)
                        .header(HttpHeaders.AUTHORIZATION, "Bearer " + jwt))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.name").value("Sales Analysis"));

        WorkspaceResponse updated = new WorkspaceResponse(
                workspaceId, "Updated Sales", "dash-1", "sales-analysis", 0, 2, "EDITOR", now, now
        );
        when(workspaceService.updateWorkspace(eq(principal), eq(workspaceId), any())).thenReturn(updated);
        mockMvc.perform(put("/api/v1/workspaces/" + workspaceId)
                        .header(HttpHeaders.AUTHORIZATION, "Bearer " + jwt)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {
                                  "name": "Updated Sales",
                                  "dashboardId": "dash-1",
                                  "clientSlug": "sales-analysis",
                                  "schemaVersion": 2
                                }
                                """))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.name").value("Updated Sales"))
                .andExpect(jsonPath("$.role").value("EDITOR"));

        doNothing().when(workspaceService).deleteWorkspace(principal, workspaceId);
        mockMvc.perform(delete("/api/v1/workspaces/" + workspaceId)
                        .header(HttpHeaders.AUTHORIZATION, "Bearer " + jwt))
                .andExpect(status().isNoContent());
    }

    @Test
    void returns400ForInvalidInputAndInvalidUuidAnd403ForForbiddenAnd404ForMissing() throws Exception {
        UUID userId = UUID.randomUUID();
        UUID sessionId = UUID.randomUUID();
        UUID workspaceId = UUID.randomUUID();
        String jwt = jwtService.generateAccessToken(userId, sessionId);
        stubActiveDeviceSession(userId, sessionId);

        // 400 invalid body
        mockMvc.perform(post("/api/v1/workspaces")
                        .header(HttpHeaders.AUTHORIZATION, "Bearer " + jwt)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"\"}"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.status").value(400))
                .andExpect(jsonPath("$.validationErrors.name").exists());

        // 400 invalid UUID
        mockMvc.perform(get("/api/v1/workspaces/not-a-uuid")
                        .header(HttpHeaders.AUTHORIZATION, "Bearer " + jwt))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.status").value(400));

        // 403 insufficient permissions
        doThrow(new AccessDeniedException("Only workspace OWNER can delete this workspace"))
                .when(workspaceService).deleteWorkspace(any(), eq(workspaceId));
        mockMvc.perform(delete("/api/v1/workspaces/" + workspaceId)
                        .header(HttpHeaders.AUTHORIZATION, "Bearer " + jwt))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.status").value(403));

        // 404 nonexistent workspace
        when(workspaceService.getWorkspace(any(), eq(workspaceId)))
                .thenThrow(new ResourceNotFoundException("Workspace not found"));
        mockMvc.perform(get("/api/v1/workspaces/" + workspaceId)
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

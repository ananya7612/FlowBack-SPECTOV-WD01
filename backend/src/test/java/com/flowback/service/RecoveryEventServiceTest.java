package com.flowback.service;

import com.flowback.dto.recovery.RecoveryEventResponse;
import com.flowback.dto.workspace.PagedResponse;
import com.flowback.entity.RecoveryEvent;
import com.flowback.entity.RecoveryEventType;
import com.flowback.entity.User;
import com.flowback.entity.Workspace;
import com.flowback.entity.WorkspaceMember;
import com.flowback.entity.WorkspaceRole;
import com.flowback.exception.ResourceNotFoundException;
import com.flowback.repository.DeviceSessionRepository;
import com.flowback.repository.RecoveryEventRepository;
import com.flowback.repository.UserRepository;
import com.flowback.repository.WorkspaceMemberRepository;
import com.flowback.repository.WorkspaceRepository;
import com.flowback.security.AuthenticatedPrincipal;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.data.domain.PageImpl;
import org.springframework.data.domain.PageRequest;
import org.springframework.security.access.AccessDeniedException;
import tools.jackson.databind.ObjectMapper;

import java.time.LocalDateTime;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

class RecoveryEventServiceTest {

    private RecoveryEventRepository recoveryEventRepository;
    private WorkspaceRepository workspaceRepository;
    private WorkspaceMemberRepository workspaceMemberRepository;
    private UserRepository userRepository;
    private RecoveryEventService recoveryEventService;

    private User viewer;
    private AuthenticatedPrincipal principal;
    private Workspace workspace;

    @BeforeEach
    void setUp() {
        recoveryEventRepository = mock(RecoveryEventRepository.class);
        workspaceRepository = mock(WorkspaceRepository.class);
        workspaceMemberRepository = mock(WorkspaceMemberRepository.class);
        userRepository = mock(UserRepository.class);
        DeviceSessionRepository deviceSessionRepository = mock(DeviceSessionRepository.class);
        ObjectMapper objectMapper = new ObjectMapper();

        WorkspaceAccessSupport accessSupport = new WorkspaceAccessSupport(
                userRepository,
                deviceSessionRepository,
                workspaceRepository,
                workspaceMemberRepository,
                objectMapper
        );

        recoveryEventService = new RecoveryEventService(
                recoveryEventRepository,
                accessSupport,
                objectMapper
        );

        viewer = new User();
        viewer.setId(UUID.randomUUID());
        viewer.setEmail("viewer@example.com");
        viewer.setPasswordHash("hashed");
        viewer.setDisplayName("Viewer");
        viewer.setActive(true);

        principal = new AuthenticatedPrincipal(viewer.getId(), UUID.randomUUID());

        workspace = new Workspace();
        workspace.setId(UUID.randomUUID());
        workspace.setName("Recovery Workspace");

        when(userRepository.findById(viewer.getId())).thenReturn(Optional.of(viewer));
    }

    @Test
    void returnsPaginatedRecoveryEventsNewestFirstForMembers() {
        WorkspaceMember membership = new WorkspaceMember();
        membership.setId(UUID.randomUUID());
        membership.setWorkspace(workspace);
        membership.setUser(viewer);
        membership.setRole(WorkspaceRole.VIEWER.name());

        LocalDateTime t1 = LocalDateTime.now(ZoneOffset.UTC).minusMinutes(10);
        LocalDateTime t2 = LocalDateTime.now(ZoneOffset.UTC).minusMinutes(1);

        RecoveryEvent newer = event(RecoveryEventType.CONFLICT_RESOLVED.name(), "{\"strategy\":\"KEEP_CLIENT\"}", t2);
        RecoveryEvent older = event(RecoveryEventType.SYNC_SUCCESS.name(), "{\"resultingServerVersion\":2}", t1);

        when(workspaceRepository.existsById(workspace.getId())).thenReturn(true);
        when(workspaceMemberRepository.findByWorkspaceIdAndUserId(workspace.getId(), viewer.getId()))
                .thenReturn(Optional.of(membership));
        when(recoveryEventRepository.findAllByWorkspaceIdOrderByCreatedAtDesc(
                eq(workspace.getId()), eq(PageRequest.of(0, 20))))
                .thenReturn(new PageImpl<>(List.of(newer, older), PageRequest.of(0, 20), 2));

        PagedResponse<RecoveryEventResponse> page =
                recoveryEventService.listRecoveryEvents(principal, workspace.getId(), 0, 20);

        assertThat(page.totalElements()).isEqualTo(2);
        assertThat(page.content()).hasSize(2);
        assertThat(page.content().get(0).eventType()).isEqualTo("CONFLICT_RESOLVED");
        assertThat(page.content().get(0).detailsJson().get("strategy").asString()).isEqualTo("KEEP_CLIENT");
        assertThat(page.content().get(1).eventType()).isEqualTo("SYNC_SUCCESS");
    }

    @Test
    void rejectsNonMembersAndMissingWorkspaces() {
        when(workspaceRepository.existsById(workspace.getId())).thenReturn(true);
        when(workspaceMemberRepository.findByWorkspaceIdAndUserId(workspace.getId(), viewer.getId()))
                .thenReturn(Optional.empty());

        assertThatThrownBy(() -> recoveryEventService.listRecoveryEvents(principal, workspace.getId(), 0, 20))
                .isInstanceOf(AccessDeniedException.class);

        UUID missingId = UUID.randomUUID();
        when(workspaceRepository.existsById(missingId)).thenReturn(false);
        assertThatThrownBy(() -> recoveryEventService.listRecoveryEvents(principal, missingId, 0, 20))
                .isInstanceOf(ResourceNotFoundException.class);
    }

    private RecoveryEvent event(String type, String detailsJson, LocalDateTime createdAt) {
        RecoveryEvent event = new RecoveryEvent();
        event.setId(UUID.randomUUID());
        event.setWorkspace(workspace);
        event.setActorUser(viewer);
        event.setEventType(type);
        event.setDetailsJson(detailsJson);
        event.setCreatedAt(createdAt);
        return event;
    }
}

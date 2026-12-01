package com.flowback.service;

import com.flowback.dto.workspace.CreateWorkspaceRequest;
import com.flowback.dto.workspace.PagedResponse;
import com.flowback.dto.workspace.UpdateWorkspaceRequest;
import com.flowback.dto.workspace.WorkspaceResponse;
import com.flowback.entity.User;
import com.flowback.entity.Workspace;
import com.flowback.entity.WorkspaceMember;
import com.flowback.entity.WorkspaceRole;
import com.flowback.exception.ResourceNotFoundException;
import com.flowback.repository.RecoveryEventRepository;
import com.flowback.repository.StateConflictRepository;
import com.flowback.repository.SyncOperationRepository;
import com.flowback.repository.UserRepository;
import com.flowback.repository.WorkspaceMemberRepository;
import com.flowback.repository.WorkspaceRepository;
import com.flowback.repository.WorkspaceSnapshotRepository;
import com.flowback.security.AuthenticatedPrincipal;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.mockito.InOrder;
import org.springframework.data.domain.PageImpl;
import org.springframework.data.domain.PageRequest;
import org.springframework.security.access.AccessDeniedException;

import java.time.LocalDateTime;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.inOrder;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

class WorkspaceServiceTest {

    private WorkspaceRepository workspaceRepository;
    private WorkspaceMemberRepository workspaceMemberRepository;
    private UserRepository userRepository;
    private WorkspaceSnapshotRepository workspaceSnapshotRepository;
    private SyncOperationRepository syncOperationRepository;
    private StateConflictRepository stateConflictRepository;
    private RecoveryEventRepository recoveryEventRepository;
    private WorkspaceService workspaceService;

    private User currentUser;
    private AuthenticatedPrincipal principal;

    @BeforeEach
    void setUp() {
        workspaceRepository = mock(WorkspaceRepository.class);
        workspaceMemberRepository = mock(WorkspaceMemberRepository.class);
        userRepository = mock(UserRepository.class);
        workspaceSnapshotRepository = mock(WorkspaceSnapshotRepository.class);
        syncOperationRepository = mock(SyncOperationRepository.class);
        stateConflictRepository = mock(StateConflictRepository.class);
        recoveryEventRepository = mock(RecoveryEventRepository.class);

        workspaceService = new WorkspaceService(
                workspaceRepository,
                workspaceMemberRepository,
                userRepository,
                workspaceSnapshotRepository,
                syncOperationRepository,
                stateConflictRepository,
                recoveryEventRepository
        );

        currentUser = activeUser();
        principal = new AuthenticatedPrincipal(currentUser.getId(), UUID.randomUUID());
        when(userRepository.findById(currentUser.getId())).thenReturn(Optional.of(currentUser));
    }

    @Test
    void createsWorkspaceAndAutomaticOwnerMembership() {
        UUID clientWorkspaceId = UUID.randomUUID();
        when(workspaceRepository.existsById(clientWorkspaceId)).thenReturn(false);
        when(workspaceRepository.save(any(Workspace.class))).thenAnswer(inv -> inv.getArgument(0));
        when(workspaceMemberRepository.save(any(WorkspaceMember.class))).thenAnswer(inv -> inv.getArgument(0));

        WorkspaceResponse response = workspaceService.createWorkspace(
                principal,
                new CreateWorkspaceRequest(clientWorkspaceId, "  Q4 Analytics ", "dash-1", " q4-analytics ", 2)
        );

        ArgumentCaptor<WorkspaceMember> memberCaptor = ArgumentCaptor.forClass(WorkspaceMember.class);
        verify(workspaceMemberRepository).save(memberCaptor.capture());
        WorkspaceMember savedMember = memberCaptor.getValue();

        assertThat(response.id()).isEqualTo(clientWorkspaceId);
        assertThat(response.name()).isEqualTo("Q4 Analytics");
        assertThat(response.dashboardId()).isEqualTo("dash-1");
        assertThat(response.clientSlug()).isEqualTo("q4-analytics");
        assertThat(response.schemaVersion()).isEqualTo(2);
        assertThat(response.currentServerVersion()).isEqualTo(0);
        assertThat(response.role()).isEqualTo("OWNER");

        assertThat(savedMember.getUser().getId()).isEqualTo(currentUser.getId());
        assertThat(savedMember.getWorkspace().getId()).isEqualTo(clientWorkspaceId);
        assertThat(savedMember.getRole()).isEqualTo("OWNER");
    }

    @Test
    void listsOnlyAccessibleWorkspacesForAuthenticatedUser() {
        Workspace ws1 = workspace("Alpha");
        WorkspaceMember m1 = member(ws1, currentUser, WorkspaceRole.OWNER);

        when(workspaceMemberRepository.findAllByUserIdWithWorkspace(eq(currentUser.getId()), any(PageRequest.class)))
                .thenReturn(new PageImpl<>(List.of(m1), PageRequest.of(0, 20), 1));

        PagedResponse<WorkspaceResponse> page = workspaceService.listWorkspaces(principal, 0, 20);

        assertThat(page.totalElements()).isEqualTo(1);
        assertThat(page.content()).hasSize(1);
        assertThat(page.content().getFirst().name()).isEqualTo("Alpha");
        assertThat(page.content().getFirst().role()).isEqualTo("OWNER");
    }

    @Test
    void allowsOwnerEditorAndViewerToReadAndDeniesNonMembers() {
        Workspace ws = workspace("Shared Workspace");
        when(workspaceRepository.findById(ws.getId())).thenReturn(Optional.of(ws));

        for (WorkspaceRole role : WorkspaceRole.values()) {
            when(workspaceMemberRepository.findByWorkspaceIdAndUserId(ws.getId(), currentUser.getId()))
                    .thenReturn(Optional.of(member(ws, currentUser, role)));

            WorkspaceResponse response = workspaceService.getWorkspace(principal, ws.getId());
            assertThat(response.id()).isEqualTo(ws.getId());
            assertThat(response.role()).isEqualTo(role.name());
        }

        when(workspaceMemberRepository.findByWorkspaceIdAndUserId(ws.getId(), currentUser.getId()))
                .thenReturn(Optional.empty());
        assertThatThrownBy(() -> workspaceService.getWorkspace(principal, ws.getId()))
                .isInstanceOf(AccessDeniedException.class);
    }

    @Test
    void allowsOwnerAndEditorToUpdateButRejectsViewer() {
        Workspace ws = workspace("Original Name");
        when(workspaceRepository.findById(ws.getId())).thenReturn(Optional.of(ws));
        when(workspaceRepository.save(any(Workspace.class))).thenAnswer(inv -> inv.getArgument(0));

        // EDITOR succeeds
        when(workspaceMemberRepository.findByWorkspaceIdAndUserId(ws.getId(), currentUser.getId()))
                .thenReturn(Optional.of(member(ws, currentUser, WorkspaceRole.EDITOR)));
        WorkspaceResponse updated = workspaceService.updateWorkspace(
                principal,
                ws.getId(),
                new UpdateWorkspaceRequest("Updated Name", "dash-2", "updated-slug", 3)
        );
        assertThat(updated.name()).isEqualTo("Updated Name");
        assertThat(updated.role()).isEqualTo("EDITOR");
        assertThat(updated.schemaVersion()).isEqualTo(3);

        // VIEWER rejected
        when(workspaceMemberRepository.findByWorkspaceIdAndUserId(ws.getId(), currentUser.getId()))
                .thenReturn(Optional.of(member(ws, currentUser, WorkspaceRole.VIEWER)));
        assertThatThrownBy(() -> workspaceService.updateWorkspace(
                principal,
                ws.getId(),
                new UpdateWorkspaceRequest("Blocked", null, null, null)
        )).isInstanceOf(AccessDeniedException.class);
    }

    @Test
    void deletesWorkspaceSafelyInReverseForeignKeyOrderOnlyForOwner() {
        Workspace ws = workspace("Delete Me");
        when(workspaceRepository.findById(ws.getId())).thenReturn(Optional.of(ws));

        // EDITOR rejected
        when(workspaceMemberRepository.findByWorkspaceIdAndUserId(ws.getId(), currentUser.getId()))
                .thenReturn(Optional.of(member(ws, currentUser, WorkspaceRole.EDITOR)));
        assertThatThrownBy(() -> workspaceService.deleteWorkspace(principal, ws.getId()))
                .isInstanceOf(AccessDeniedException.class);
        verify(workspaceRepository, never()).delete(any());

        // VIEWER rejected
        when(workspaceMemberRepository.findByWorkspaceIdAndUserId(ws.getId(), currentUser.getId()))
                .thenReturn(Optional.of(member(ws, currentUser, WorkspaceRole.VIEWER)));
        assertThatThrownBy(() -> workspaceService.deleteWorkspace(principal, ws.getId()))
                .isInstanceOf(AccessDeniedException.class);
        verify(workspaceRepository, never()).delete(any());

        // OWNER succeeds in reverse FK order
        when(workspaceMemberRepository.findByWorkspaceIdAndUserId(ws.getId(), currentUser.getId()))
                .thenReturn(Optional.of(member(ws, currentUser, WorkspaceRole.OWNER)));

        workspaceService.deleteWorkspace(principal, ws.getId());

        InOrder order = inOrder(
                recoveryEventRepository,
                stateConflictRepository,
                syncOperationRepository,
                workspaceSnapshotRepository,
                workspaceMemberRepository,
                workspaceRepository
        );
        order.verify(recoveryEventRepository).deleteAllByWorkspaceId(ws.getId());
        order.verify(stateConflictRepository).deleteAllByWorkspaceId(ws.getId());
        order.verify(syncOperationRepository).deleteAllByWorkspaceId(ws.getId());
        order.verify(workspaceSnapshotRepository).deleteAllByWorkspaceId(ws.getId());
        order.verify(workspaceMemberRepository).deleteAllByWorkspaceId(ws.getId());
        order.verify(workspaceRepository).delete(ws);
    }

    @Test
    void throwsNotFoundForMissingWorkspace() {
        UUID missingId = UUID.randomUUID();
        when(workspaceRepository.findById(missingId)).thenReturn(Optional.empty());

        assertThatThrownBy(() -> workspaceService.getWorkspace(principal, missingId))
                .isInstanceOf(ResourceNotFoundException.class);
        assertThatThrownBy(() -> workspaceService.updateWorkspace(
                principal,
                missingId,
                new UpdateWorkspaceRequest("Name", null, null, null)
        )).isInstanceOf(ResourceNotFoundException.class);
        assertThatThrownBy(() -> workspaceService.deleteWorkspace(principal, missingId))
                .isInstanceOf(ResourceNotFoundException.class);
    }

    private User activeUser() {
        User user = new User();
        user.setId(UUID.randomUUID());
        user.setEmail("owner@example.com");
        user.setPasswordHash("hashed");
        user.setDisplayName("Owner");
        user.setActive(true);
        LocalDateTime now = LocalDateTime.now(ZoneOffset.UTC);
        user.setCreatedAt(now);
        user.setUpdatedAt(now);
        return user;
    }

    private Workspace workspace(String name) {
        Workspace ws = new Workspace();
        ws.setId(UUID.randomUUID());
        ws.setName(name);
        ws.setCurrentServerVersion(0);
        ws.setSchemaVersion(1);
        LocalDateTime now = LocalDateTime.now(ZoneOffset.UTC);
        ws.setCreatedAt(now);
        ws.setUpdatedAt(now);
        return ws;
    }

    private WorkspaceMember member(Workspace ws, User user, WorkspaceRole role) {
        WorkspaceMember member = new WorkspaceMember();
        member.setId(UUID.randomUUID());
        member.setWorkspace(ws);
        member.setUser(user);
        member.setRole(role.name());
        member.setCreatedAt(LocalDateTime.now(ZoneOffset.UTC));
        return member;
    }
}

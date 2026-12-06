package com.flowback.service;

import com.flowback.dto.snapshot.CreateSnapshotRequest;
import com.flowback.dto.snapshot.WorkspaceSnapshotResponse;
import com.flowback.dto.workspace.PagedResponse;
import com.flowback.entity.DeviceSession;
import com.flowback.entity.User;
import com.flowback.entity.Workspace;
import com.flowback.entity.WorkspaceMember;
import com.flowback.entity.WorkspaceRole;
import com.flowback.entity.WorkspaceSnapshot;
import com.flowback.exception.BadRequestException;
import com.flowback.exception.ConflictException;
import com.flowback.exception.ResourceNotFoundException;
import com.flowback.repository.DeviceSessionRepository;
import com.flowback.repository.UserRepository;
import com.flowback.repository.WorkspaceMemberRepository;
import com.flowback.repository.WorkspaceRepository;
import com.flowback.repository.WorkspaceSnapshotRepository;
import com.flowback.security.AuthenticatedPrincipal;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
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
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

class WorkspaceSnapshotServiceTest {

    private WorkspaceRepository workspaceRepository;
    private WorkspaceMemberRepository workspaceMemberRepository;
    private WorkspaceSnapshotRepository workspaceSnapshotRepository;
    private UserRepository userRepository;
    private DeviceSessionRepository deviceSessionRepository;
    private ObjectMapper objectMapper;
    private WorkspaceSnapshotService snapshotService;

    private User actorUser;
    private DeviceSession deviceSession;
    private AuthenticatedPrincipal principal;
    private Workspace workspace;

    @BeforeEach
    void setUp() {
        workspaceRepository = mock(WorkspaceRepository.class);
        workspaceMemberRepository = mock(WorkspaceMemberRepository.class);
        workspaceSnapshotRepository = mock(WorkspaceSnapshotRepository.class);
        userRepository = mock(UserRepository.class);
        deviceSessionRepository = mock(DeviceSessionRepository.class);
        objectMapper = new ObjectMapper();

        snapshotService = new WorkspaceSnapshotService(
                workspaceRepository,
                workspaceMemberRepository,
                workspaceSnapshotRepository,
                userRepository,
                deviceSessionRepository,
                objectMapper
        );

        actorUser = activeUser();
        deviceSession = activeSession(actorUser);
        principal = new AuthenticatedPrincipal(actorUser.getId(), deviceSession.getId());
        workspace = workspace();

        when(userRepository.findById(actorUser.getId())).thenReturn(Optional.of(actorUser));
        when(deviceSessionRepository.findByIdAndUserId(deviceSession.getId(), actorUser.getId()))
                .thenReturn(Optional.of(deviceSession));
    }

    @Test
    void createsManualSnapshotIncrementsServerVersionAndAssociatesUserAndSession() throws Exception {
        workspace.setCurrentServerVersion(2);
        when(workspaceRepository.findByIdForUpdate(workspace.getId())).thenReturn(Optional.of(workspace));
        when(workspaceMemberRepository.findByWorkspaceIdAndUserId(workspace.getId(), actorUser.getId()))
                .thenReturn(Optional.of(member(workspace, actorUser, WorkspaceRole.EDITOR)));
        when(workspaceSnapshotRepository.findMaxServerVersionByWorkspaceId(workspace.getId()))
                .thenReturn(Optional.of(2));
        when(workspaceRepository.save(any(Workspace.class))).thenAnswer(inv -> inv.getArgument(0));
        when(workspaceSnapshotRepository.save(any(WorkspaceSnapshot.class))).thenAnswer(inv -> inv.getArgument(0));

        CreateSnapshotRequest request = new CreateSnapshotRequest(
                null,
                objectMapper.readTree("{\"period\":\"6\",\"notes\":\"Q3 findings\",\"scrollY\":180}"),
                null,
                "manual"
        );

        WorkspaceSnapshotResponse response = snapshotService.createSnapshot(principal, workspace.getId(), request);

        ArgumentCaptor<WorkspaceSnapshot> snapshotCaptor = ArgumentCaptor.forClass(WorkspaceSnapshot.class);
        verify(workspaceSnapshotRepository).save(snapshotCaptor.capture());
        WorkspaceSnapshot saved = snapshotCaptor.getValue();

        assertThat(saved.getServerVersion()).isEqualTo(3);
        assertThat(workspace.getCurrentServerVersion()).isEqualTo(3);
        assertThat(saved.getCreatedByUser().getId()).isEqualTo(actorUser.getId());
        assertThat(saved.getDeviceSession().getId()).isEqualTo(deviceSession.getId());
        assertThat(saved.getReason()).isEqualTo("manual");

        assertThat(response.serverVersion()).isEqualTo(3);
        assertThat(response.createdByUserId()).isEqualTo(actorUser.getId());
        assertThat(response.deviceSessionId()).isEqualTo(deviceSession.getId());
        assertThat(response.snapshotJson().get("notes").asString()).isEqualTo("Q3 findings");
    }

    @Test
    void preventsOverwritingExistingSnapshotIdAndRejectsViewerAndInvalidJson() throws Exception {
        when(workspaceRepository.findByIdForUpdate(workspace.getId())).thenReturn(Optional.of(workspace));

        // VIEWER cannot create snapshot
        when(workspaceMemberRepository.findByWorkspaceIdAndUserId(workspace.getId(), actorUser.getId()))
                .thenReturn(Optional.of(member(workspace, actorUser, WorkspaceRole.VIEWER)));
        CreateSnapshotRequest validReq = new CreateSnapshotRequest(
                null, objectMapper.readTree("{\"period\":\"6\"}"), 1, "manual"
        );
        assertThatThrownBy(() -> snapshotService.createSnapshot(principal, workspace.getId(), validReq))
                .isInstanceOf(AccessDeniedException.class);
        verify(workspaceSnapshotRepository, never()).save(any());

        // OWNER with duplicate snapshot ID -> 409 Conflict
        UUID existingId = UUID.randomUUID();
        when(workspaceMemberRepository.findByWorkspaceIdAndUserId(workspace.getId(), actorUser.getId()))
                .thenReturn(Optional.of(member(workspace, actorUser, WorkspaceRole.OWNER)));
        when(workspaceSnapshotRepository.existsById(existingId)).thenReturn(true);
        CreateSnapshotRequest duplicateIdReq = new CreateSnapshotRequest(
                existingId, objectMapper.readTree("{\"period\":\"6\"}"), 1, "manual"
        );
        assertThatThrownBy(() -> snapshotService.createSnapshot(principal, workspace.getId(), duplicateIdReq))
                .isInstanceOf(ConflictException.class);

        // Non-object JSON -> 400 BadRequestException
        CreateSnapshotRequest invalidJsonReq = new CreateSnapshotRequest(
                null, objectMapper.readTree("\"not-an-object\""), 1, "manual"
        );
        assertThatThrownBy(() -> snapshotService.createSnapshot(principal, workspace.getId(), invalidJsonReq))
                .isInstanceOf(BadRequestException.class);
    }

    @Test
    void listsRetrievesLatestByIdAndByVersionWithMembershipAndWorkspaceIsolation() {
        when(workspaceRepository.existsById(workspace.getId())).thenReturn(true);
        when(workspaceMemberRepository.findByWorkspaceIdAndUserId(workspace.getId(), actorUser.getId()))
                .thenReturn(Optional.of(member(workspace, actorUser, WorkspaceRole.VIEWER)));

        WorkspaceSnapshot snap2 = snapshot(workspace, actorUser, 2, "{\"notes\":\"v2\"}");
        WorkspaceSnapshot snap1 = snapshot(workspace, actorUser, 1, "{\"notes\":\"v1\"}");

        when(workspaceSnapshotRepository.findAllByWorkspaceIdOrderByServerVersionDescCreatedAtDesc(
                eq(workspace.getId()), any(PageRequest.class)))
                .thenReturn(new PageImpl<>(List.of(snap2, snap1), PageRequest.of(0, 20), 2));
        when(workspaceSnapshotRepository.findTopByWorkspaceIdOrderByServerVersionDescCreatedAtDesc(workspace.getId()))
                .thenReturn(Optional.of(snap2));
        when(workspaceSnapshotRepository.findByIdAndWorkspaceId(snap1.getId(), workspace.getId()))
                .thenReturn(Optional.of(snap1));
        when(workspaceSnapshotRepository.findByWorkspaceIdAndServerVersion(workspace.getId(), 1))
                .thenReturn(Optional.of(snap1));

        PagedResponse<WorkspaceSnapshotResponse> page =
                snapshotService.listSnapshots(principal, workspace.getId(), 0, 20);
        assertThat(page.content()).hasSize(2);
        assertThat(page.content().get(0).serverVersion()).isEqualTo(2);
        assertThat(page.content().get(1).serverVersion()).isEqualTo(1);

        assertThat(snapshotService.getLatestSnapshot(principal, workspace.getId()).id()).isEqualTo(snap2.getId());
        assertThat(snapshotService.getSnapshotById(principal, workspace.getId(), snap1.getId()).serverVersion())
                .isEqualTo(1);
        assertThat(snapshotService.getSnapshotByVersion(principal, workspace.getId(), 1).id())
                .isEqualTo(snap1.getId());

        // Snapshot from another workspace -> 404
        UUID otherSnapshotId = UUID.randomUUID();
        when(workspaceSnapshotRepository.findByIdAndWorkspaceId(otherSnapshotId, workspace.getId()))
                .thenReturn(Optional.empty());
        assertThatThrownBy(() -> snapshotService.getSnapshotById(principal, workspace.getId(), otherSnapshotId))
                .isInstanceOf(ResourceNotFoundException.class);

        // Non-member -> 403
        when(workspaceMemberRepository.findByWorkspaceIdAndUserId(workspace.getId(), actorUser.getId()))
                .thenReturn(Optional.empty());
        assertThatThrownBy(() -> snapshotService.getLatestSnapshot(principal, workspace.getId()))
                .isInstanceOf(AccessDeniedException.class);
    }

    @Test
    void rejectsCrossAccountNonMemberAcrossAllSnapshotEndpoints() throws Exception {
        User outsider = activeUser();
        outsider.setId(UUID.randomUUID());
        outsider.setEmail("outsider@example.com");
        AuthenticatedPrincipal outsiderPrincipal = new AuthenticatedPrincipal(outsider.getId(), UUID.randomUUID());
        UUID snapId = UUID.randomUUID();

        when(userRepository.findById(outsider.getId())).thenReturn(Optional.of(outsider));
        when(workspaceRepository.existsById(workspace.getId())).thenReturn(true);
        when(workspaceRepository.findByIdForUpdate(workspace.getId())).thenReturn(Optional.of(workspace));
        when(workspaceMemberRepository.findByWorkspaceIdAndUserId(workspace.getId(), outsider.getId()))
                .thenReturn(Optional.empty());

        CreateSnapshotRequest req = new CreateSnapshotRequest(
                null, objectMapper.readTree("{\"period\":\"6\"}"), 1, "manual"
        );
        assertThatThrownBy(() -> snapshotService.createSnapshot(outsiderPrincipal, workspace.getId(), req))
                .isInstanceOf(AccessDeniedException.class);
        assertThatThrownBy(() -> snapshotService.listSnapshots(outsiderPrincipal, workspace.getId(), 0, 20))
                .isInstanceOf(AccessDeniedException.class);
        assertThatThrownBy(() -> snapshotService.getSnapshotById(outsiderPrincipal, workspace.getId(), snapId))
                .isInstanceOf(AccessDeniedException.class);
        assertThatThrownBy(() -> snapshotService.getSnapshotByVersion(outsiderPrincipal, workspace.getId(), 1))
                .isInstanceOf(AccessDeniedException.class);
        assertThatThrownBy(() -> snapshotService.getLatestSnapshot(outsiderPrincipal, workspace.getId()))
                .isInstanceOf(AccessDeniedException.class);
    }

    private User activeUser() {
        User user = new User();
        user.setId(UUID.randomUUID());
        user.setEmail("editor@example.com");
        user.setPasswordHash("hashed");
        user.setDisplayName("Editor");
        user.setActive(true);
        LocalDateTime now = LocalDateTime.now(ZoneOffset.UTC);
        user.setCreatedAt(now);
        user.setUpdatedAt(now);
        return user;
    }

    private DeviceSession activeSession(User user) {
        LocalDateTime now = LocalDateTime.now(ZoneOffset.UTC);
        DeviceSession session = new DeviceSession();
        session.setId(UUID.randomUUID());
        session.setUser(user);
        session.setCreatedAt(now);
        session.setLastSeenAt(now);
        session.setExpiresAt(now.plusDays(7));
        return session;
    }

    private Workspace workspace() {
        Workspace ws = new Workspace();
        ws.setId(UUID.randomUUID());
        ws.setName("Analytics");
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

    private WorkspaceSnapshot snapshot(Workspace ws, User user, int serverVersion, String json) {
        WorkspaceSnapshot snap = new WorkspaceSnapshot();
        snap.setId(UUID.randomUUID());
        snap.setWorkspace(ws);
        snap.setCreatedByUser(user);
        snap.setDeviceSession(deviceSession);
        snap.setServerVersion(serverVersion);
        snap.setSchemaVersion(1);
        snap.setReason("manual");
        snap.setSnapshotJson(json);
        snap.setCreatedAt(LocalDateTime.now(ZoneOffset.UTC));
        return snap;
    }
}

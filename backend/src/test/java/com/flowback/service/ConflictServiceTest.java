package com.flowback.service;

import com.flowback.dto.conflict.ConflictResponse;
import com.flowback.dto.conflict.ResolveConflictRequest;
import com.flowback.dto.workspace.PagedResponse;
import com.flowback.entity.ConflictResolutionStrategy;
import com.flowback.entity.ConflictStatus;
import com.flowback.entity.DeviceSession;
import com.flowback.entity.RecoveryEventType;
import com.flowback.entity.StateConflict;
import com.flowback.entity.User;
import com.flowback.entity.Workspace;
import com.flowback.entity.WorkspaceMember;
import com.flowback.entity.WorkspaceRole;
import com.flowback.entity.WorkspaceSnapshot;
import com.flowback.exception.BadRequestException;
import com.flowback.exception.ConflictException;
import com.flowback.exception.ResourceNotFoundException;
import com.flowback.repository.DeviceSessionRepository;
import com.flowback.repository.StateConflictRepository;
import com.flowback.repository.UserRepository;
import com.flowback.repository.WorkspaceMemberRepository;
import com.flowback.repository.WorkspaceRepository;
import com.flowback.repository.WorkspaceSnapshotRepository;
import com.flowback.security.AuthenticatedPrincipal;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.InOrder;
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
import static org.mockito.Mockito.inOrder;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

class ConflictServiceTest {

    private StateConflictRepository stateConflictRepository;
    private WorkspaceRepository workspaceRepository;
    private WorkspaceMemberRepository workspaceMemberRepository;
    private WorkspaceSnapshotRepository workspaceSnapshotRepository;
    private UserRepository userRepository;
    private DeviceSessionRepository deviceSessionRepository;
    private RecoveryEventService recoveryEventService;
    private ObjectMapper objectMapper;
    private ConflictService conflictService;

    private User actor;
    private DeviceSession session;
    private AuthenticatedPrincipal principal;
    private Workspace workspace;
    private WorkspaceSnapshot serverSnapshot;

    @BeforeEach
    void setUp() {
        stateConflictRepository = mock(StateConflictRepository.class);
        workspaceRepository = mock(WorkspaceRepository.class);
        workspaceMemberRepository = mock(WorkspaceMemberRepository.class);
        workspaceSnapshotRepository = mock(WorkspaceSnapshotRepository.class);
        userRepository = mock(UserRepository.class);
        deviceSessionRepository = mock(DeviceSessionRepository.class);
        recoveryEventService = mock(RecoveryEventService.class);
        objectMapper = new ObjectMapper();

        WorkspaceAccessSupport accessSupport = new WorkspaceAccessSupport(
                userRepository,
                deviceSessionRepository,
                workspaceRepository,
                workspaceMemberRepository,
                objectMapper
        );

        conflictService = new ConflictService(
                stateConflictRepository,
                workspaceRepository,
                workspaceSnapshotRepository,
                recoveryEventService,
                accessSupport,
                objectMapper
        );

        actor = activeUser();
        session = activeSession(actor);
        principal = new AuthenticatedPrincipal(actor.getId(), session.getId());
        workspace = workspace(2);
        serverSnapshot = snapshot(workspace, actor, 2, "{\"notes\":\"Server v2\"}");

        when(userRepository.findById(actor.getId())).thenReturn(Optional.of(actor));
        when(deviceSessionRepository.findByIdAndUserId(session.getId(), actor.getId()))
                .thenReturn(Optional.of(session));
    }

    @Test
    void listsAndRetrievesConflictsAndRejectsCrossWorkspaceLookup() {
        StateConflict c1 = openConflict(workspace, serverSnapshot, "{\"notes\":\"Client v1\"}");
        when(workspaceRepository.existsById(workspace.getId())).thenReturn(true);
        when(workspaceMemberRepository.findByWorkspaceIdAndUserId(workspace.getId(), actor.getId()))
                .thenReturn(Optional.of(member(workspace, actor, WorkspaceRole.VIEWER)));
        when(stateConflictRepository.findAllByWorkspaceIdOrderByCreatedAtDesc(eq(workspace.getId()), any(PageRequest.class)))
                .thenReturn(new PageImpl<>(List.of(c1), PageRequest.of(0, 20), 1));
        when(stateConflictRepository.findByIdAndWorkspaceId(c1.getId(), workspace.getId()))
                .thenReturn(Optional.of(c1));

        PagedResponse<ConflictResponse> list =
                conflictService.listConflicts(principal, workspace.getId(), null, 0, 20);
        assertThat(list.content()).hasSize(1);
        assertThat(list.content().getFirst().id()).isEqualTo(c1.getId());

        ConflictResponse detail = conflictService.getConflict(principal, workspace.getId(), c1.getId());
        assertThat(detail.status()).isEqualTo("OPEN");

        UUID otherConflictId = UUID.randomUUID();
        when(stateConflictRepository.findByIdAndWorkspaceId(otherConflictId, workspace.getId()))
                .thenReturn(Optional.empty());
        assertThatThrownBy(() -> conflictService.getConflict(principal, workspace.getId(), otherConflictId))
                .isInstanceOf(ResourceNotFoundException.class);
    }

    @Test
    void resolvesConflictWithKeepServerWithoutCreatingDuplicateSnapshot() {
        StateConflict conflict = openConflict(workspace, serverSnapshot, "{\"notes\":\"Client\"}");
        when(workspaceRepository.findByIdForUpdate(workspace.getId())).thenReturn(Optional.of(workspace));
        when(workspaceMemberRepository.findByWorkspaceIdAndUserId(workspace.getId(), actor.getId()))
                .thenReturn(Optional.of(member(workspace, actor, WorkspaceRole.EDITOR)));
        when(stateConflictRepository.findByIdAndWorkspaceIdForUpdate(conflict.getId(), workspace.getId()))
                .thenReturn(Optional.of(conflict));
        when(workspaceSnapshotRepository.findByWorkspaceIdAndServerVersion(workspace.getId(), 2))
                .thenReturn(Optional.of(serverSnapshot));
        when(stateConflictRepository.save(any(StateConflict.class))).thenAnswer(inv -> inv.getArgument(0));

        ConflictResponse resolved = conflictService.resolveConflict(
                principal,
                workspace.getId(),
                conflict.getId(),
                new ResolveConflictRequest(ConflictResolutionStrategy.KEEP_SERVER, null, null)
        );

        assertThat(resolved.status()).isEqualTo(ConflictStatus.RESOLVED.name());
        assertThat(resolved.resolutionStrategy()).isEqualTo("KEEP_SERVER");
        assertThat(resolved.resolvedSnapshotId()).isEqualTo(serverSnapshot.getId());
        assertThat(resolved.resolvedByUserId()).isEqualTo(actor.getId());
        assertThat(resolved.resolvedAt()).isNotNull();
        assertThat(workspace.getCurrentServerVersion()).isEqualTo(2);

        verify(workspaceSnapshotRepository, never()).save(any());
        verify(recoveryEventService).recordEvent(
                eq(workspace),
                eq(actor),
                eq(session),
                eq(RecoveryEventType.CONFLICT_RESOLVED),
                eq(serverSnapshot),
                eq(serverSnapshot),
                any(),
                any()
        );

        // Deadlock-safe lock ordering: Workspace locked before StateConflict
        InOrder lockOrder = inOrder(workspaceRepository, stateConflictRepository);
        lockOrder.verify(workspaceRepository).findByIdForUpdate(workspace.getId());
        lockOrder.verify(stateConflictRepository).findByIdAndWorkspaceIdForUpdate(conflict.getId(), workspace.getId());
    }

    @Test
    void resolvesConflictWithKeepClientCreatingNewSnapshotVersion() {
        StateConflict conflict = openConflict(workspace, serverSnapshot, "{\"notes\":\"Client wins\"}");
        when(workspaceRepository.findByIdForUpdate(workspace.getId())).thenReturn(Optional.of(workspace));
        when(workspaceMemberRepository.findByWorkspaceIdAndUserId(workspace.getId(), actor.getId()))
                .thenReturn(Optional.of(member(workspace, actor, WorkspaceRole.OWNER)));
        when(stateConflictRepository.findByIdAndWorkspaceIdForUpdate(conflict.getId(), workspace.getId()))
                .thenReturn(Optional.of(conflict));
        when(workspaceSnapshotRepository.findMaxServerVersionByWorkspaceId(workspace.getId()))
                .thenReturn(Optional.of(2));
        when(workspaceRepository.save(any(Workspace.class))).thenAnswer(inv -> inv.getArgument(0));
        when(workspaceSnapshotRepository.save(any(WorkspaceSnapshot.class))).thenAnswer(inv -> inv.getArgument(0));
        when(stateConflictRepository.save(any(StateConflict.class))).thenAnswer(inv -> inv.getArgument(0));

        ConflictResponse resolved = conflictService.resolveConflict(
                principal,
                workspace.getId(),
                conflict.getId(),
                new ResolveConflictRequest(ConflictResolutionStrategy.KEEP_CLIENT, null, null)
        );

        assertThat(resolved.status()).isEqualTo("RESOLVED");
        assertThat(resolved.resolutionStrategy()).isEqualTo("KEEP_CLIENT");
        assertThat(resolved.resolvedSnapshotId()).isNotNull().isNotEqualTo(serverSnapshot.getId());
        assertThat(workspace.getCurrentServerVersion()).isEqualTo(3);

        verify(workspaceSnapshotRepository).save(any(WorkspaceSnapshot.class));
        verify(recoveryEventService).recordEvent(
                eq(workspace),
                eq(actor),
                eq(session),
                eq(RecoveryEventType.CONFLICT_RESOLVED),
                eq(serverSnapshot),
                any(WorkspaceSnapshot.class),
                any(),
                any()
        );
    }

    @Test
    void resolvesConflictWithMergeAndValidatesMergedJson() throws Exception {
        StateConflict conflict = openConflict(workspace, serverSnapshot, "{\"notes\":\"Client\"}");
        when(workspaceRepository.findByIdForUpdate(workspace.getId())).thenReturn(Optional.of(workspace));
        when(workspaceMemberRepository.findByWorkspaceIdAndUserId(workspace.getId(), actor.getId()))
                .thenReturn(Optional.of(member(workspace, actor, WorkspaceRole.OWNER)));
        when(stateConflictRepository.findByIdAndWorkspaceIdForUpdate(conflict.getId(), workspace.getId()))
                .thenReturn(Optional.of(conflict));
        when(workspaceSnapshotRepository.findMaxServerVersionByWorkspaceId(workspace.getId()))
                .thenReturn(Optional.of(2));
        when(workspaceRepository.save(any(Workspace.class))).thenAnswer(inv -> inv.getArgument(0));
        when(workspaceSnapshotRepository.save(any(WorkspaceSnapshot.class))).thenAnswer(inv -> inv.getArgument(0));
        when(stateConflictRepository.save(any(StateConflict.class))).thenAnswer(inv -> inv.getArgument(0));

        // Missing mergedSnapshotJson -> 400
        assertThatThrownBy(() -> conflictService.resolveConflict(
                principal,
                workspace.getId(),
                conflict.getId(),
                new ResolveConflictRequest(ConflictResolutionStrategy.MERGE, null, null)
        )).isInstanceOf(BadRequestException.class);

        // Valid MERGE -> 200
        ConflictResponse resolved = conflictService.resolveConflict(
                principal,
                workspace.getId(),
                conflict.getId(),
                new ResolveConflictRequest(
                        ConflictResolutionStrategy.MERGE,
                        objectMapper.readTree("{\"notes\":\"Merged client+server\"}"),
                        2
                )
        );

        assertThat(resolved.status()).isEqualTo("RESOLVED");
        assertThat(resolved.resolutionStrategy()).isEqualTo("MERGE");
        assertThat(workspace.getCurrentServerVersion()).isEqualTo(3);
        assertThat(workspace.getSchemaVersion()).isEqualTo(2);
    }

    @Test
    void rejectsAlreadyResolvedConflictAndViewerResolution() {
        StateConflict resolvedConflict = openConflict(workspace, serverSnapshot, "{\"notes\":\"Client\"}");
        resolvedConflict.setStatus(ConflictStatus.RESOLVED.name());

        when(workspaceRepository.findByIdForUpdate(workspace.getId())).thenReturn(Optional.of(workspace));
        when(workspaceMemberRepository.findByWorkspaceIdAndUserId(workspace.getId(), actor.getId()))
                .thenReturn(Optional.of(member(workspace, actor, WorkspaceRole.OWNER)));
        when(stateConflictRepository.findByIdAndWorkspaceIdForUpdate(resolvedConflict.getId(), workspace.getId()))
                .thenReturn(Optional.of(resolvedConflict));

        assertThatThrownBy(() -> conflictService.resolveConflict(
                principal,
                workspace.getId(),
                resolvedConflict.getId(),
                new ResolveConflictRequest(ConflictResolutionStrategy.KEEP_SERVER, null, null)
        )).isInstanceOf(ConflictException.class);

        // VIEWER rejected -> 403
        when(workspaceMemberRepository.findByWorkspaceIdAndUserId(workspace.getId(), actor.getId()))
                .thenReturn(Optional.of(member(workspace, actor, WorkspaceRole.VIEWER)));
        assertThatThrownBy(() -> conflictService.resolveConflict(
                principal,
                workspace.getId(),
                resolvedConflict.getId(),
                new ResolveConflictRequest(ConflictResolutionStrategy.KEEP_SERVER, null, null)
        )).isInstanceOf(AccessDeniedException.class);
    }

    @Test
    void rejectsCrossAccountNonMembersOnListGetAndResolve() {
        User outsider = activeUser();
        outsider.setId(UUID.randomUUID());
        outsider.setEmail("outsider@example.com");
        AuthenticatedPrincipal outsiderPrincipal = new AuthenticatedPrincipal(outsider.getId(), UUID.randomUUID());
        UUID conflictId = UUID.randomUUID();

        when(userRepository.findById(outsider.getId())).thenReturn(Optional.of(outsider));
        when(workspaceRepository.existsById(workspace.getId())).thenReturn(true);
        when(workspaceRepository.findByIdForUpdate(workspace.getId())).thenReturn(Optional.of(workspace));
        when(workspaceMemberRepository.findByWorkspaceIdAndUserId(workspace.getId(), outsider.getId()))
                .thenReturn(Optional.empty());

        assertThatThrownBy(() -> conflictService.listConflicts(outsiderPrincipal, workspace.getId(), "OPEN", 0, 20))
                .isInstanceOf(AccessDeniedException.class);
        assertThatThrownBy(() -> conflictService.getConflict(outsiderPrincipal, workspace.getId(), conflictId))
                .isInstanceOf(AccessDeniedException.class);
        assertThatThrownBy(() -> conflictService.resolveConflict(
                outsiderPrincipal,
                workspace.getId(),
                conflictId,
                new ResolveConflictRequest(ConflictResolutionStrategy.KEEP_SERVER, null, null)
        )).isInstanceOf(AccessDeniedException.class);
    }

    @Test
    void resolvesKeepServerUsingCurrentHeadSnapshotWhenServerAdvancedBeyondConflict() {
        Workspace advancedWorkspace = workspace(3);
        advancedWorkspace.setId(workspace.getId());
        WorkspaceSnapshot headSnapshot = snapshot(advancedWorkspace, actor, 3, "{\"notes\":\"Server v3\"}");

        StateConflict conflict = openConflict(advancedWorkspace, serverSnapshot, "{\"notes\":\"Client\"}");
        conflict.setServerVersion(2);

        when(workspaceRepository.findByIdForUpdate(advancedWorkspace.getId())).thenReturn(Optional.of(advancedWorkspace));
        when(workspaceMemberRepository.findByWorkspaceIdAndUserId(advancedWorkspace.getId(), actor.getId()))
                .thenReturn(Optional.of(member(advancedWorkspace, actor, WorkspaceRole.OWNER)));
        when(stateConflictRepository.findByIdAndWorkspaceIdForUpdate(conflict.getId(), advancedWorkspace.getId()))
                .thenReturn(Optional.of(conflict));
        when(workspaceSnapshotRepository.findByWorkspaceIdAndServerVersion(advancedWorkspace.getId(), 3))
                .thenReturn(Optional.of(headSnapshot));
        when(stateConflictRepository.save(any(StateConflict.class))).thenAnswer(inv -> inv.getArgument(0));

        ConflictResponse resolved = conflictService.resolveConflict(
                principal,
                advancedWorkspace.getId(),
                conflict.getId(),
                new ResolveConflictRequest(ConflictResolutionStrategy.KEEP_SERVER, null, null)
        );

        assertThat(resolved.status()).isEqualTo(ConflictStatus.RESOLVED.name());
        assertThat(resolved.resolutionStrategy()).isEqualTo("KEEP_SERVER");
        assertThat(resolved.resolvedSnapshotId()).isEqualTo(headSnapshot.getId());
        verify(workspaceSnapshotRepository, never()).save(any());
        verify(recoveryEventService).recordEvent(
                eq(advancedWorkspace),
                eq(actor),
                eq(session),
                eq(RecoveryEventType.CONFLICT_RESOLVED),
                eq(serverSnapshot),
                eq(headSnapshot),
                any(),
                any()
        );
    }

    @Test
    void resolvesKeepServerWhenWorkspaceIsAtVersionZeroWithNullServerSnapshot() {
        Workspace emptyWorkspace = workspace(0);
        StateConflict conflict = openConflict(emptyWorkspace, null, "{\"notes\":\"Client\"}");
        conflict.setBaseServerVersion(1);
        conflict.setServerVersion(0);

        when(workspaceRepository.findByIdForUpdate(emptyWorkspace.getId())).thenReturn(Optional.of(emptyWorkspace));
        when(workspaceMemberRepository.findByWorkspaceIdAndUserId(emptyWorkspace.getId(), actor.getId()))
                .thenReturn(Optional.of(member(emptyWorkspace, actor, WorkspaceRole.OWNER)));
        when(stateConflictRepository.findByIdAndWorkspaceIdForUpdate(conflict.getId(), emptyWorkspace.getId()))
                .thenReturn(Optional.of(conflict));
        when(stateConflictRepository.save(any(StateConflict.class))).thenAnswer(inv -> inv.getArgument(0));

        ConflictResponse resolved = conflictService.resolveConflict(
                principal,
                emptyWorkspace.getId(),
                conflict.getId(),
                new ResolveConflictRequest(ConflictResolutionStrategy.KEEP_SERVER, null, null)
        );

        assertThat(resolved.status()).isEqualTo(ConflictStatus.RESOLVED.name());
        assertThat(resolved.resolutionStrategy()).isEqualTo("KEEP_SERVER");
        assertThat(resolved.resolvedSnapshotId()).isNull();
        verify(workspaceSnapshotRepository, never()).save(any());
    }

    private User activeUser() {
        User user = new User();
        user.setId(UUID.randomUUID());
        user.setEmail("resolver@example.com");
        user.setPasswordHash("hashed");
        user.setDisplayName("Resolver");
        user.setActive(true);
        LocalDateTime now = LocalDateTime.now(ZoneOffset.UTC);
        user.setCreatedAt(now);
        user.setUpdatedAt(now);
        return user;
    }

    private DeviceSession activeSession(User user) {
        LocalDateTime now = LocalDateTime.now(ZoneOffset.UTC);
        DeviceSession ds = new DeviceSession();
        ds.setId(UUID.randomUUID());
        ds.setUser(user);
        ds.setCreatedAt(now);
        ds.setLastSeenAt(now);
        ds.setExpiresAt(now.plusDays(7));
        return ds;
    }

    private Workspace workspace(int currentVersion) {
        Workspace ws = new Workspace();
        ws.setId(UUID.randomUUID());
        ws.setName("Conflict Workspace");
        ws.setCurrentServerVersion(currentVersion);
        ws.setSchemaVersion(1);
        LocalDateTime now = LocalDateTime.now(ZoneOffset.UTC);
        ws.setCreatedAt(now);
        ws.setUpdatedAt(now);
        return ws;
    }

    private WorkspaceMember member(Workspace ws, User user, WorkspaceRole role) {
        WorkspaceMember m = new WorkspaceMember();
        m.setId(UUID.randomUUID());
        m.setWorkspace(ws);
        m.setUser(user);
        m.setRole(role.name());
        m.setCreatedAt(LocalDateTime.now(ZoneOffset.UTC));
        return m;
    }

    private WorkspaceSnapshot snapshot(Workspace ws, User user, int serverVersion, String json) {
        WorkspaceSnapshot snap = new WorkspaceSnapshot();
        snap.setId(UUID.randomUUID());
        snap.setWorkspace(ws);
        snap.setCreatedByUser(user);
        snap.setDeviceSession(session);
        snap.setServerVersion(serverVersion);
        snap.setSchemaVersion(1);
        snap.setReason("sync");
        snap.setSnapshotJson(json);
        snap.setCreatedAt(LocalDateTime.now(ZoneOffset.UTC));
        return snap;
    }

    private StateConflict openConflict(Workspace ws, WorkspaceSnapshot serverSnap, String clientJson) {
        StateConflict conflict = new StateConflict();
        conflict.setId(UUID.randomUUID());
        conflict.setWorkspace(ws);
        conflict.setBaseServerVersion(1);
        conflict.setServerVersion(2);
        conflict.setServerSnapshot(serverSnap);
        conflict.setClientSnapshotJson(clientJson);
        conflict.setStatus(ConflictStatus.OPEN.name());
        conflict.setCreatedAt(LocalDateTime.now(ZoneOffset.UTC));
        return conflict;
    }
}

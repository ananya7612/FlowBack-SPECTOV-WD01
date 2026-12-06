package com.flowback.service;

import com.flowback.dto.sync.SyncRequest;
import com.flowback.dto.sync.SyncResponse;
import com.flowback.entity.ConflictStatus;
import com.flowback.entity.DeviceSession;
import com.flowback.entity.RecoveryEventType;
import com.flowback.entity.StateConflict;
import com.flowback.entity.SyncOperation;
import com.flowback.entity.SyncOutcome;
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
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.security.access.AccessDeniedException;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

import java.time.LocalDateTime;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.ArgumentMatchers.isNull;
import static org.mockito.Mockito.inOrder;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

class SyncServiceTest {

    private WorkspaceRepository workspaceRepository;
    private WorkspaceMemberRepository workspaceMemberRepository;
    private WorkspaceSnapshotRepository workspaceSnapshotRepository;
    private SyncOperationRepository syncOperationRepository;
    private StateConflictRepository stateConflictRepository;
    private UserRepository userRepository;
    private DeviceSessionRepository deviceSessionRepository;
    private RecoveryEventService recoveryEventService;
    private ObjectMapper objectMapper;
    private SyncService syncService;

    private User actor;
    private DeviceSession session;
    private AuthenticatedPrincipal principal;
    private Workspace workspace;

    @BeforeEach
    void setUp() {
        workspaceRepository = mock(WorkspaceRepository.class);
        workspaceMemberRepository = mock(WorkspaceMemberRepository.class);
        workspaceSnapshotRepository = mock(WorkspaceSnapshotRepository.class);
        syncOperationRepository = mock(SyncOperationRepository.class);
        stateConflictRepository = mock(StateConflictRepository.class);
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

        syncService = new SyncService(
                workspaceRepository,
                workspaceSnapshotRepository,
                syncOperationRepository,
                stateConflictRepository,
                recoveryEventService,
                accessSupport,
                objectMapper
        );

        actor = activeUser();
        session = activeSession(actor);
        principal = new AuthenticatedPrincipal(actor.getId(), session.getId());
        workspace = workspace(1);

        when(userRepository.findById(actor.getId())).thenReturn(Optional.of(actor));
        when(deviceSessionRepository.findByIdAndUserId(session.getId(), actor.getId()))
                .thenReturn(Optional.of(session));
    }

    @Test
    void synchronizesSuccessfullyIncrementsVersionCreatesSnapshotSyncOpAndRecoveryEvent() throws Exception {
        WorkspaceSnapshot prevSnapshot = snapshot(workspace, actor, 1, "{\"period\":\"6\"}");
        when(workspaceRepository.findByIdForUpdate(workspace.getId())).thenReturn(Optional.of(workspace));
        when(workspaceMemberRepository.findByWorkspaceIdAndUserId(workspace.getId(), actor.getId()))
                .thenReturn(Optional.of(member(workspace, actor, WorkspaceRole.EDITOR)));
        when(syncOperationRepository.findByWorkspaceIdAndIdempotencyKey(workspace.getId(), "op-1"))
                .thenReturn(Optional.empty());
        when(workspaceSnapshotRepository.findMaxServerVersionByWorkspaceId(workspace.getId()))
                .thenReturn(Optional.of(1));
        when(workspaceSnapshotRepository.findByWorkspaceIdAndServerVersion(workspace.getId(), 1))
                .thenReturn(Optional.of(prevSnapshot));
        when(workspaceRepository.save(any(Workspace.class))).thenAnswer(inv -> inv.getArgument(0));
        when(workspaceSnapshotRepository.save(any(WorkspaceSnapshot.class))).thenAnswer(inv -> inv.getArgument(0));
        when(syncOperationRepository.save(any(SyncOperation.class))).thenAnswer(inv -> inv.getArgument(0));

        SyncRequest request = new SyncRequest(
                "op-1",
                1,
                5,
                2,
                objectMapper.readTree("{\"dashboard\":\"business-analyst\",\"unsavedWork\":{\"notes\":\"Updated\"}}")
        );

        SyncResponse response = syncService.synchronize(principal, workspace.getId(), request);

        assertThat(response.outcome()).isEqualTo(SyncOutcome.SUCCESS.name());
        assertThat(response.responseStatus()).isEqualTo(200);
        assertThat(response.baseServerVersion()).isEqualTo(1);
        assertThat(response.localRevision()).isEqualTo(5);
        assertThat(response.resultingServerVersion()).isEqualTo(2);
        assertThat(response.schemaVersion()).isEqualTo(2);
        assertThat(response.snapshotId()).isNotNull();
        assertThat(response.snapshot()).isNotNull();
        assertThat(response.conflict()).isNull();
        assertThat(workspace.getCurrentServerVersion()).isEqualTo(2);

        ArgumentCaptor<SyncOperation> opCaptor = ArgumentCaptor.forClass(SyncOperation.class);
        verify(syncOperationRepository).save(opCaptor.capture());
        SyncOperation savedOp = opCaptor.getValue();
        assertThat(savedOp.getOutcome()).isEqualTo(SyncOutcome.SUCCESS.name());
        assertThat(savedOp.getLocalRevision()).isEqualTo(5);
        assertThat(savedOp.getResultingServerVersion()).isEqualTo(2);
        assertThat(savedOp.getResponseStatus()).isEqualTo(200);
        assertThat(savedOp.getResponsePayloadJson()).isNotBlank();

        verify(recoveryEventService).recordEvent(
                eq(workspace),
                eq(actor),
                eq(session),
                eq(RecoveryEventType.SYNC_SUCCESS),
                eq(prevSnapshot),
                any(WorkspaceSnapshot.class),
                any(),
                any()
        );
    }

    @Test
    void detectsStaleVersionConflictPreservesBothStatesAndRecordsConflictAndRecoveryEvent() throws Exception {
        workspace.setCurrentServerVersion(3);
        WorkspaceSnapshot serverSnapshot = snapshot(workspace, actor, 3, "{\"notes\":\"Server v3\"}");

        when(workspaceRepository.findByIdForUpdate(workspace.getId())).thenReturn(Optional.of(workspace));
        when(workspaceMemberRepository.findByWorkspaceIdAndUserId(workspace.getId(), actor.getId()))
                .thenReturn(Optional.of(member(workspace, actor, WorkspaceRole.OWNER)));
        when(syncOperationRepository.findByWorkspaceIdAndIdempotencyKey(workspace.getId(), "op-stale"))
                .thenReturn(Optional.empty());
        when(workspaceSnapshotRepository.findByWorkspaceIdAndServerVersion(workspace.getId(), 3))
                .thenReturn(Optional.of(serverSnapshot));
        List<String> payloadsAtSaveTime = new ArrayList<>();
        when(syncOperationRepository.save(any(SyncOperation.class))).thenAnswer(inv -> {
            SyncOperation op = inv.getArgument(0);
            payloadsAtSaveTime.add(op.getResponsePayloadJson());
            return op;
        });
        when(stateConflictRepository.save(any(StateConflict.class))).thenAnswer(inv -> inv.getArgument(0));

        SyncRequest request = new SyncRequest(
                "op-stale",
                1,
                9,
                1,
                objectMapper.readTree("{\"notes\":\"Offline client edit\"}")
        );

        SyncResponse response = syncService.synchronize(principal, workspace.getId(), request);

        assertThat(response.outcome()).isEqualTo(SyncOutcome.CONFLICT.name());
        assertThat(response.responseStatus()).isEqualTo(409);
        assertThat(response.resultingServerVersion()).isEqualTo(3);
        assertThat(response.conflict()).isNotNull();
        assertThat(response.conflict().status()).isEqualTo(ConflictStatus.OPEN.name());
        assertThat(response.conflict().baseServerVersion()).isEqualTo(1);
        assertThat(response.conflict().serverVersion()).isEqualTo(3);
        assertThat(response.conflict().serverSnapshotId()).isEqualTo(serverSnapshot.getId());
        assertThat(response.conflict().clientSnapshotJson().get("notes").asString())
                .isEqualTo("Offline client edit");
        assertThat(response.conflict().serverSnapshotJson().get("notes").asString())
                .isEqualTo("Server v3");

        // Server version and snapshots remain unchanged
        assertThat(workspace.getCurrentServerVersion()).isEqualTo(3);
        verify(workspaceSnapshotRepository, never()).save(any());

        ArgumentCaptor<SyncOperation> opCaptor = ArgumentCaptor.forClass(SyncOperation.class);
        ArgumentCaptor<StateConflict> conflictCaptor = ArgumentCaptor.forClass(StateConflict.class);
        @SuppressWarnings("unchecked")
        ArgumentCaptor<Map<String, Object>> detailsCaptor = ArgumentCaptor.forClass(Map.class);

        InOrder saveOrder = inOrder(syncOperationRepository, stateConflictRepository, recoveryEventService);
        saveOrder.verify(syncOperationRepository, times(1)).save(opCaptor.capture());
        saveOrder.verify(stateConflictRepository, times(1)).save(conflictCaptor.capture());
        saveOrder.verify(recoveryEventService, times(1)).recordEvent(
                eq(workspace),
                eq(actor),
                eq(session),
                eq(RecoveryEventType.SYNC_CONFLICT),
                isNull(),
                eq(serverSnapshot),
                detailsCaptor.capture(),
                any()
        );

        assertThat(payloadsAtSaveTime).hasSize(1);
        assertThat(payloadsAtSaveTime.getFirst()).isNotBlank();

        SyncOperation savedOp = opCaptor.getValue();
        assertThat(savedOp.getId()).isEqualTo(response.syncOperationId());
        assertThat(savedOp.getOutcome()).isEqualTo(SyncOutcome.CONFLICT.name());
        assertThat(savedOp.getResponseStatus()).isEqualTo(409);
        assertThat(savedOp.getResponsePayloadJson()).isNotBlank();

        JsonNode storedResponse = objectMapper.readTree(savedOp.getResponsePayloadJson());
        assertThat(storedResponse.get("syncOperationId").asString()).isEqualTo(response.syncOperationId().toString());
        assertThat(storedResponse.get("outcome").asString()).isEqualTo(SyncOutcome.CONFLICT.name());
        assertThat(storedResponse.get("responseStatus").asInt()).isEqualTo(409);
        assertThat(storedResponse.get("conflict").get("id").asString()).isEqualTo(response.conflict().id().toString());
        assertThat(storedResponse.get("conflict").get("status").asString()).isEqualTo(ConflictStatus.OPEN.name());
        assertThat(storedResponse.get("conflict").get("baseServerVersion").asInt()).isEqualTo(1);
        assertThat(storedResponse.get("conflict").get("serverVersion").asInt()).isEqualTo(3);
        assertThat(storedResponse.get("conflict").get("serverSnapshotId").asString())
                .isEqualTo(serverSnapshot.getId().toString());
        assertThat(storedResponse.get("conflict").get("clientSnapshotJson").get("notes").asString())
                .isEqualTo("Offline client edit");
        assertThat(storedResponse.get("conflict").get("serverSnapshotJson").get("notes").asString())
                .isEqualTo("Server v3");

        StateConflict savedConflict = conflictCaptor.getValue();
        assertThat(savedConflict.getId()).isEqualTo(response.conflict().id());
        assertThat(savedConflict.getSyncOperation().getId()).isEqualTo(savedOp.getId());
        assertThat(savedConflict.getStatus()).isEqualTo(ConflictStatus.OPEN.name());

        Map<String, Object> recordedDetails = detailsCaptor.getValue();
        assertThat(recordedDetails)
                .containsEntry("syncOperationId", savedOp.getId().toString())
                .containsEntry("conflictId", savedConflict.getId().toString())
                .containsEntry("idempotencyKey", "op-stale")
                .containsEntry("baseServerVersion", 1)
                .containsEntry("serverVersion", 3)
                .containsEntry("localRevision", 9);
    }

    @Test
    void replaysIdenticalIdempotentRequestAndRejectsReusedKeyWithDifferentPayload() throws Exception {
        UUID snapId = UUID.randomUUID();
        UUID opId = UUID.randomUUID();
        LocalDateTime now = LocalDateTime.now(ZoneOffset.UTC);

        SyncResponse originalResponse = new SyncResponse(
                opId,
                workspace.getId(),
                "idem-1",
                SyncOutcome.SUCCESS.name(),
                200,
                1,
                4,
                2,
                1,
                snapId,
                new com.flowback.dto.snapshot.WorkspaceSnapshotResponse(
                        snapId,
                        workspace.getId(),
                        2,
                        1,
                        objectMapper.readTree("{\"a\":1,\"b\":2}"),
                        "sync",
                        actor.getId(),
                        session.getId(),
                        now
                ),
                null,
                now
        );

        SyncOperation existingOp = new SyncOperation();
        existingOp.setId(opId);
        existingOp.setWorkspace(workspace);
        existingOp.setIdempotencyKey("idem-1");
        existingOp.setBaseServerVersion(1);
        existingOp.setLocalRevision(4);
        existingOp.setResultingServerVersion(2);
        existingOp.setOutcome(SyncOutcome.SUCCESS.name());
        existingOp.setResponseStatus(200);
        existingOp.setResponsePayloadJson(objectMapper.writeValueAsString(originalResponse));

        when(workspaceRepository.findByIdForUpdate(workspace.getId())).thenReturn(Optional.of(workspace));
        when(workspaceMemberRepository.findByWorkspaceIdAndUserId(workspace.getId(), actor.getId()))
                .thenReturn(Optional.of(member(workspace, actor, WorkspaceRole.OWNER)));
        when(syncOperationRepository.findByWorkspaceIdAndIdempotencyKey(workspace.getId(), "idem-1"))
                .thenReturn(Optional.of(existingOp));

        // Same payload with different JSON key order -> returns exact stored result, no new saves
        SyncRequest replayReq = new SyncRequest(
                "idem-1", 1, 4, 1, objectMapper.readTree("{\"b\":2,\"a\":1}")
        );
        SyncResponse replayed = syncService.synchronize(principal, workspace.getId(), replayReq);
        assertThat(replayed.syncOperationId()).isEqualTo(opId);
        assertThat(replayed.resultingServerVersion()).isEqualTo(2);
        verify(workspaceSnapshotRepository, never()).save(any());
        verify(syncOperationRepository, never()).save(any());

        // Different snapshot payload with same key -> 409 ConflictException
        SyncRequest mutatedSnapshotReq = new SyncRequest(
                "idem-1", 1, 4, 1, objectMapper.readTree("{\"a\":999,\"b\":2}")
        );
        assertThatThrownBy(() -> syncService.synchronize(principal, workspace.getId(), mutatedSnapshotReq))
                .isInstanceOf(ConflictException.class);

        // Different localRevision with same key -> 409 ConflictException
        SyncRequest mutatedRevisionReq = new SyncRequest(
                "idem-1", 1, 5, 1, objectMapper.readTree("{\"a\":1,\"b\":2}")
        );
        assertThatThrownBy(() -> syncService.synchronize(principal, workspace.getId(), mutatedRevisionReq))
                .isInstanceOf(ConflictException.class);
    }

    @Test
    void enforcesPermissionsMissingWorkspaceBadJsonAndConcurrentDuplicateConstraint() throws Exception {
        // Missing workspace -> 404
        UUID missingWsId = UUID.randomUUID();
        when(workspaceRepository.findByIdForUpdate(missingWsId)).thenReturn(Optional.empty());
        SyncRequest req = new SyncRequest("k1", 0, 1, 1, objectMapper.readTree("{\"notes\":\"x\"}"));
        assertThatThrownBy(() -> syncService.synchronize(principal, missingWsId, req))
                .isInstanceOf(ResourceNotFoundException.class);

        // Non-member -> 403
        when(workspaceRepository.findByIdForUpdate(workspace.getId())).thenReturn(Optional.of(workspace));
        when(workspaceMemberRepository.findByWorkspaceIdAndUserId(workspace.getId(), actor.getId()))
                .thenReturn(Optional.empty());
        assertThatThrownBy(() -> syncService.synchronize(principal, workspace.getId(), req))
                .isInstanceOf(AccessDeniedException.class);

        // VIEWER -> 403
        when(workspaceMemberRepository.findByWorkspaceIdAndUserId(workspace.getId(), actor.getId()))
                .thenReturn(Optional.of(member(workspace, actor, WorkspaceRole.VIEWER)));
        assertThatThrownBy(() -> syncService.synchronize(principal, workspace.getId(), req))
                .isInstanceOf(AccessDeniedException.class);

        // Invalid JSON scalar -> 400
        when(workspaceMemberRepository.findByWorkspaceIdAndUserId(workspace.getId(), actor.getId()))
                .thenReturn(Optional.of(member(workspace, actor, WorkspaceRole.OWNER)));
        SyncRequest badJsonReq = new SyncRequest("k2", 1, 1, 1, objectMapper.readTree("123"));
        assertThatThrownBy(() -> syncService.synchronize(principal, workspace.getId(), badJsonReq))
                .isInstanceOf(BadRequestException.class);

        // Concurrent unique constraint collision -> 409 ConflictException
        when(syncOperationRepository.findByWorkspaceIdAndIdempotencyKey(workspace.getId(), "race-key"))
                .thenReturn(Optional.empty());
        when(workspaceSnapshotRepository.findMaxServerVersionByWorkspaceId(workspace.getId()))
                .thenReturn(Optional.of(1));
        when(workspaceSnapshotRepository.save(any(WorkspaceSnapshot.class)))
                .thenThrow(new DataIntegrityViolationException("Duplicate entry"));
        SyncRequest raceReq = new SyncRequest("race-key", 1, 1, 1, objectMapper.readTree("{\"notes\":\"race\"}"));
        assertThatThrownBy(() -> syncService.synchronize(principal, workspace.getId(), raceReq))
                .isInstanceOf(ConflictException.class);
    }

    private User activeUser() {
        User user = new User();
        user.setId(UUID.randomUUID());
        user.setEmail("sync@example.com");
        user.setPasswordHash("hashed");
        user.setDisplayName("Sync User");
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
        ws.setName("Sync Workspace");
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
}

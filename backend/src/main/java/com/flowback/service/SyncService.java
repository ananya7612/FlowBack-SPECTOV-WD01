package com.flowback.service;

import com.flowback.dto.conflict.ConflictResponse;
import com.flowback.dto.snapshot.WorkspaceSnapshotResponse;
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
import com.flowback.entity.WorkspaceSnapshot;
import com.flowback.exception.ConflictException;
import com.flowback.repository.StateConflictRepository;
import com.flowback.repository.SyncOperationRepository;
import com.flowback.repository.WorkspaceRepository;
import com.flowback.repository.WorkspaceSnapshotRepository;
import com.flowback.security.AuthenticatedPrincipal;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.core.JacksonException;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

import java.time.LocalDateTime;
import java.time.ZoneOffset;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import java.util.UUID;

@Service
public class SyncService {

    private static final String SYNC_SNAPSHOT_REASON = "sync";

    private final WorkspaceRepository workspaceRepository;
    private final WorkspaceSnapshotRepository workspaceSnapshotRepository;
    private final SyncOperationRepository syncOperationRepository;
    private final StateConflictRepository stateConflictRepository;
    private final RecoveryEventService recoveryEventService;
    private final WorkspaceAccessSupport accessSupport;
    private final ObjectMapper objectMapper;

    public SyncService(
            WorkspaceRepository workspaceRepository,
            WorkspaceSnapshotRepository workspaceSnapshotRepository,
            SyncOperationRepository syncOperationRepository,
            StateConflictRepository stateConflictRepository,
            RecoveryEventService recoveryEventService,
            WorkspaceAccessSupport accessSupport,
            ObjectMapper objectMapper
    ) {
        this.workspaceRepository = workspaceRepository;
        this.workspaceSnapshotRepository = workspaceSnapshotRepository;
        this.syncOperationRepository = syncOperationRepository;
        this.stateConflictRepository = stateConflictRepository;
        this.recoveryEventService = recoveryEventService;
        this.accessSupport = accessSupport;
        this.objectMapper = objectMapper;
    }

    @Transactional
    public SyncResponse synchronize(
            AuthenticatedPrincipal principal,
            UUID workspaceId,
            SyncRequest request
    ) {
        User user = accessSupport.requireActiveUser(principal);
        Workspace workspace = accessSupport.lockWritableWorkspace(workspaceId, user.getId(), "synchronize workspace state");

        String idempotencyKey = request.idempotencyKey().trim();
        JsonNode normalizedSnapshotNode =
                accessSupport.normalizeJsonObjectNode(request.snapshotJson(), "snapshotJson");
        String canonicalSnapshotJson = accessSupport.writeJson(normalizedSnapshotNode);

        Optional<SyncOperation> existingOp =
                syncOperationRepository.findByWorkspaceIdAndIdempotencyKey(workspaceId, idempotencyKey);
        if (existingOp.isPresent()) {
            return replayIdempotentOperation(existingOp.get(), request, normalizedSnapshotNode);
        }

        DeviceSession deviceSession = accessSupport.resolveDeviceSession(principal, user);
        LocalDateTime now = LocalDateTime.now(ZoneOffset.UTC);

        int currentVersion = workspace.getCurrentServerVersion() != null
                ? workspace.getCurrentServerVersion()
                : 0;

        if (!Objects.equals(request.baseServerVersion(), currentVersion)) {
            return handleStaleVersionConflict(
                    workspace,
                    user,
                    deviceSession,
                    idempotencyKey,
                    request,
                    canonicalSnapshotJson,
                    currentVersion,
                    now
            );
        }

        return handleSuccessfulSync(
                workspace,
                user,
                deviceSession,
                idempotencyKey,
                request,
                canonicalSnapshotJson,
                currentVersion,
                now
        );
    }

    private SyncResponse handleSuccessfulSync(
            Workspace workspace,
            User user,
            DeviceSession deviceSession,
            String idempotencyKey,
            SyncRequest request,
            String canonicalSnapshotJson,
            int currentVersion,
            LocalDateTime now
    ) {
        int maxSnapshotVersion = workspaceSnapshotRepository
                .findMaxServerVersionByWorkspaceId(workspace.getId())
                .orElse(0);
        int nextVersion = Math.max(currentVersion, maxSnapshotVersion) + 1;

        Optional<WorkspaceSnapshot> previousSnapshot = currentVersion > 0
                ? workspaceSnapshotRepository.findByWorkspaceIdAndServerVersion(workspace.getId(), currentVersion)
                : Optional.empty();

        WorkspaceSnapshot newSnapshot = new WorkspaceSnapshot();
        newSnapshot.setId(UUID.randomUUID());
        newSnapshot.setWorkspace(workspace);
        newSnapshot.setServerVersion(nextVersion);
        newSnapshot.setSchemaVersion(request.schemaVersion());
        newSnapshot.setSnapshotJson(canonicalSnapshotJson);
        newSnapshot.setReason(SYNC_SNAPSHOT_REASON);
        newSnapshot.setCreatedByUser(user);
        newSnapshot.setDeviceSession(deviceSession);
        newSnapshot.setCreatedAt(now);

        workspace.setCurrentServerVersion(nextVersion);
        workspace.setSchemaVersion(request.schemaVersion());
        workspace.setUpdatedAt(now);

        try {
            workspaceRepository.save(workspace);
            WorkspaceSnapshot savedSnapshot = workspaceSnapshotRepository.save(newSnapshot);

            UUID syncOpId = UUID.randomUUID();
            WorkspaceSnapshotResponse snapshotResponse =
                    WorkspaceSnapshotResponse.from(savedSnapshot, objectMapper);

            SyncResponse response = new SyncResponse(
                    syncOpId,
                    workspace.getId(),
                    idempotencyKey,
                    SyncOutcome.SUCCESS.name(),
                    HttpStatus.OK.value(),
                    request.baseServerVersion(),
                    request.localRevision(),
                    nextVersion,
                    request.schemaVersion(),
                    savedSnapshot.getId(),
                    snapshotResponse,
                    null,
                    now
            );

            SyncOperation operation = new SyncOperation();
            operation.setId(syncOpId);
            operation.setWorkspace(workspace);
            operation.setIdempotencyKey(idempotencyKey);
            operation.setUser(user);
            operation.setDeviceSession(deviceSession);
            operation.setBaseServerVersion(request.baseServerVersion());
            operation.setLocalRevision(request.localRevision());
            operation.setResultingServerVersion(nextVersion);
            operation.setSnapshot(savedSnapshot);
            operation.setOutcome(SyncOutcome.SUCCESS.name());
            operation.setResponseStatus(HttpStatus.OK.value());
            operation.setResponsePayloadJson(accessSupport.writeJson(response));
            operation.setCreatedAt(now);
            syncOperationRepository.save(operation);

            Map<String, Object> details = new LinkedHashMap<>();
            details.put("syncOperationId", syncOpId.toString());
            details.put("idempotencyKey", idempotencyKey);
            details.put("baseServerVersion", request.baseServerVersion());
            details.put("resultingServerVersion", nextVersion);
            details.put("localRevision", request.localRevision());

            recoveryEventService.recordEvent(
                    workspace,
                    user,
                    deviceSession,
                    RecoveryEventType.SYNC_SUCCESS,
                    previousSnapshot.orElse(null),
                    savedSnapshot,
                    details,
                    now
            );

            return response;
        } catch (DataIntegrityViolationException ex) {
            throw new ConflictException("Synchronization conflicted with a concurrent update or duplicate idempotency key");
        }
    }

    private SyncResponse handleStaleVersionConflict(
            Workspace workspace,
            User user,
            DeviceSession deviceSession,
            String idempotencyKey,
            SyncRequest request,
            String canonicalSnapshotJson,
            int currentVersion,
            LocalDateTime now
    ) {
        Optional<WorkspaceSnapshot> serverSnapshotOpt = currentVersion > 0
                ? workspaceSnapshotRepository.findByWorkspaceIdAndServerVersion(workspace.getId(), currentVersion)
                : Optional.empty();

        UUID syncOpId = UUID.randomUUID();
        SyncOperation operation = new SyncOperation();
        operation.setId(syncOpId);
        operation.setWorkspace(workspace);
        operation.setIdempotencyKey(idempotencyKey);
        operation.setUser(user);
        operation.setDeviceSession(deviceSession);
        operation.setBaseServerVersion(request.baseServerVersion());
        operation.setLocalRevision(request.localRevision());
        operation.setResultingServerVersion(currentVersion);
        operation.setSnapshot(serverSnapshotOpt.orElse(null));
        operation.setOutcome(SyncOutcome.CONFLICT.name());
        operation.setResponseStatus(HttpStatus.CONFLICT.value());
        operation.setCreatedAt(now);

        try {
            SyncOperation savedOp = syncOperationRepository.save(operation);

            StateConflict conflict = new StateConflict();
            conflict.setId(UUID.randomUUID());
            conflict.setWorkspace(workspace);
            conflict.setSyncOperation(savedOp);
            conflict.setBaseServerVersion(request.baseServerVersion());
            conflict.setServerVersion(currentVersion);
            conflict.setServerSnapshot(serverSnapshotOpt.orElse(null));
            conflict.setClientSnapshotJson(canonicalSnapshotJson);
            conflict.setStatus(ConflictStatus.OPEN.name());
            conflict.setCreatedAt(now);

            StateConflict savedConflict = stateConflictRepository.save(conflict);
            ConflictResponse conflictResponse = ConflictResponse.from(savedConflict, objectMapper);

            SyncResponse response = new SyncResponse(
                    savedOp.getId(),
                    workspace.getId(),
                    idempotencyKey,
                    SyncOutcome.CONFLICT.name(),
                    HttpStatus.CONFLICT.value(),
                    request.baseServerVersion(),
                    request.localRevision(),
                    currentVersion,
                    request.schemaVersion(),
                    serverSnapshotOpt.map(WorkspaceSnapshot::getId).orElse(null),
                    null,
                    conflictResponse,
                    now
            );

            savedOp.setResponsePayloadJson(accessSupport.writeJson(response));
            syncOperationRepository.save(savedOp);

            Map<String, Object> details = new LinkedHashMap<>();
            details.put("syncOperationId", savedOp.getId().toString());
            details.put("conflictId", savedConflict.getId().toString());
            details.put("idempotencyKey", idempotencyKey);
            details.put("baseServerVersion", request.baseServerVersion());
            details.put("serverVersion", currentVersion);
            details.put("localRevision", request.localRevision());

            recoveryEventService.recordEvent(
                    workspace,
                    user,
                    deviceSession,
                    RecoveryEventType.SYNC_CONFLICT,
                    null,
                    serverSnapshotOpt.orElse(null),
                    details,
                    now
            );

            return response;
        } catch (DataIntegrityViolationException ex) {
            throw new ConflictException("Idempotency key conflicts with an existing sync operation");
        }
    }

    private SyncResponse replayIdempotentOperation(
            SyncOperation existingOp,
            SyncRequest request,
            JsonNode normalizedRequestSnapshot
    ) {
        if (!Objects.equals(existingOp.getBaseServerVersion(), request.baseServerVersion())
                || !Objects.equals(existingOp.getLocalRevision(), request.localRevision())) {
            throw new ConflictException("Idempotency key was already used with a different sync payload");
        }

        SyncResponse storedResponse = parseStoredResponse(existingOp);

        Integer storedSchemaVersion = storedResponse.schemaVersion();
        JsonNode storedSnapshotNode = extractOriginalClientSnapshotNode(existingOp, storedResponse);

        if (!Objects.equals(storedSchemaVersion, request.schemaVersion())
                || storedSnapshotNode == null
                || !storedSnapshotNode.equals(normalizedRequestSnapshot)) {
            throw new ConflictException("Idempotency key was already used with a different sync payload");
        }

        return storedResponse;
    }

    private SyncResponse parseStoredResponse(SyncOperation existingOp) {
        if (existingOp.getResponsePayloadJson() == null || existingOp.getResponsePayloadJson().isBlank()) {
            throw new ConflictException("Existing idempotent sync operation has no stored response payload");
        }
        try {
            return objectMapper.readValue(existingOp.getResponsePayloadJson(), SyncResponse.class);
        } catch (JacksonException ex) {
            throw new IllegalStateException("Stored sync response payload could not be parsed", ex);
        }
    }

    private JsonNode extractOriginalClientSnapshotNode(SyncOperation existingOp, SyncResponse storedResponse) {
        if (storedResponse.snapshot() != null && storedResponse.snapshot().snapshotJson() != null) {
            return storedResponse.snapshot().snapshotJson();
        }
        if (storedResponse.conflict() != null && storedResponse.conflict().clientSnapshotJson() != null) {
            return storedResponse.conflict().clientSnapshotJson();
        }
        if (existingOp.getSnapshot() != null) {
            return accessSupport.readJson(existingOp.getSnapshot().getSnapshotJson());
        }
        return stateConflictRepository.findBySyncOperationId(existingOp.getId())
                .map(conflict -> accessSupport.readJson(conflict.getClientSnapshotJson()))
                .orElse(null);
    }
}

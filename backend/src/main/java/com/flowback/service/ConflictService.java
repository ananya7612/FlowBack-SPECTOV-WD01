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
import com.flowback.entity.WorkspaceSnapshot;
import com.flowback.exception.BadRequestException;
import com.flowback.exception.ConflictException;
import com.flowback.exception.ResourceNotFoundException;
import com.flowback.repository.StateConflictRepository;
import com.flowback.repository.WorkspaceRepository;
import com.flowback.repository.WorkspaceSnapshotRepository;
import com.flowback.security.AuthenticatedPrincipal;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageRequest;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

import java.time.LocalDateTime;
import java.time.ZoneOffset;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;

@Service
public class ConflictService {

    private static final String REASON_KEEP_CLIENT = "conflict_keep_client";
    private static final String REASON_MERGE = "conflict_merge";

    private final StateConflictRepository stateConflictRepository;
    private final WorkspaceRepository workspaceRepository;
    private final WorkspaceSnapshotRepository workspaceSnapshotRepository;
    private final RecoveryEventService recoveryEventService;
    private final WorkspaceAccessSupport accessSupport;
    private final ObjectMapper objectMapper;

    public ConflictService(
            StateConflictRepository stateConflictRepository,
            WorkspaceRepository workspaceRepository,
            WorkspaceSnapshotRepository workspaceSnapshotRepository,
            RecoveryEventService recoveryEventService,
            WorkspaceAccessSupport accessSupport,
            ObjectMapper objectMapper
    ) {
        this.stateConflictRepository = stateConflictRepository;
        this.workspaceRepository = workspaceRepository;
        this.workspaceSnapshotRepository = workspaceSnapshotRepository;
        this.recoveryEventService = recoveryEventService;
        this.accessSupport = accessSupport;
        this.objectMapper = objectMapper;
    }

    @Transactional(readOnly = true)
    public PagedResponse<ConflictResponse> listConflicts(
            AuthenticatedPrincipal principal,
            UUID workspaceId,
            String status,
            int page,
            int size
    ) {
        User user = accessSupport.requireActiveUser(principal);
        accessSupport.requireReadableWorkspace(workspaceId, user.getId(), "conflicts for this workspace");

        PageRequest pageable = PageRequest.of(page, size);
        Page<StateConflict> conflictPage;

        if (status != null && !status.isBlank()) {
            String normalizedStatus = normalizeConflictStatus(status);
            conflictPage = stateConflictRepository.findAllByWorkspaceIdAndStatusOrderByCreatedAtDesc(
                    workspaceId,
                    normalizedStatus,
                    pageable
            );
        } else {
            conflictPage = stateConflictRepository.findAllByWorkspaceIdOrderByCreatedAtDesc(
                    workspaceId,
                    pageable
            );
        }

        List<ConflictResponse> items = conflictPage.getContent().stream()
                .map(conflict -> ConflictResponse.from(conflict, objectMapper))
                .toList();

        return new PagedResponse<>(
                items,
                conflictPage.getNumber(),
                conflictPage.getSize(),
                conflictPage.getTotalElements(),
                conflictPage.getTotalPages()
        );
    }

    @Transactional(readOnly = true)
    public ConflictResponse getConflict(
            AuthenticatedPrincipal principal,
            UUID workspaceId,
            UUID conflictId
    ) {
        User user = accessSupport.requireActiveUser(principal);
        accessSupport.requireReadableWorkspace(workspaceId, user.getId(), "conflicts for this workspace");

        StateConflict conflict = stateConflictRepository.findByIdAndWorkspaceId(conflictId, workspaceId)
                .orElseThrow(() -> new ResourceNotFoundException("Conflict not found in this workspace"));

        return ConflictResponse.from(conflict, objectMapper);
    }

    @Transactional
    public ConflictResponse resolveConflict(
            AuthenticatedPrincipal principal,
            UUID workspaceId,
            UUID conflictId,
            ResolveConflictRequest request
    ) {
        User user = accessSupport.requireActiveUser(principal);
        Workspace workspace = accessSupport.lockWritableWorkspace(workspaceId, user.getId(), "resolve conflicts");

        StateConflict conflict = stateConflictRepository.findByIdAndWorkspaceIdForUpdate(conflictId, workspaceId)
                .orElseThrow(() -> new ResourceNotFoundException("Conflict not found in this workspace"));

        if (!ConflictStatus.OPEN.name().equalsIgnoreCase(conflict.getStatus())) {
            throw new ConflictException("Conflict has already been resolved");
        }

        DeviceSession deviceSession = accessSupport.resolveDeviceSession(principal, user);
        LocalDateTime now = LocalDateTime.now(ZoneOffset.UTC);

        int previousServerVersion = workspace.getCurrentServerVersion() != null
                ? workspace.getCurrentServerVersion()
                : 0;
        WorkspaceSnapshot resolvedSnapshot;

        switch (request.strategy()) {
            case KEEP_SERVER -> resolvedSnapshot = resolveKeepServer(workspace, conflict, previousServerVersion);
            case KEEP_CLIENT -> resolvedSnapshot = createResolvedSnapshot(
                    workspace,
                    user,
                    deviceSession,
                    conflict.getClientSnapshotJson(),
                    request.schemaVersion(),
                    REASON_KEEP_CLIENT,
                    previousServerVersion,
                    now
            );
            case MERGE -> {
                JsonNode mergedNode = accessSupport.normalizeJsonObjectNode(
                        request.mergedSnapshotJson(),
                        "mergedSnapshotJson"
                );
                resolvedSnapshot = createResolvedSnapshot(
                        workspace,
                        user,
                        deviceSession,
                        accessSupport.writeJson(mergedNode),
                        request.schemaVersion(),
                        REASON_MERGE,
                        previousServerVersion,
                        now
                );
            }
            default -> throw new BadRequestException("Unsupported conflict resolution strategy");
        }

        conflict.setStatus(ConflictStatus.RESOLVED.name());
        conflict.setResolutionStrategy(request.strategy().name());
        conflict.setResolvedSnapshot(resolvedSnapshot);
        conflict.setResolvedByUser(user);
        conflict.setResolvedAt(now);

        StateConflict savedConflict = stateConflictRepository.save(conflict);

        Map<String, Object> details = new LinkedHashMap<>();
        details.put("conflictId", savedConflict.getId().toString());
        details.put("strategy", request.strategy().name());
        details.put("baseServerVersion", conflict.getBaseServerVersion());
        details.put("conflictServerVersion", conflict.getServerVersion());
        details.put("previousServerVersion", previousServerVersion);
        details.put("resolvedServerVersion", resolvedSnapshot != null ? resolvedSnapshot.getServerVersion() : previousServerVersion);

        recoveryEventService.recordEvent(
                workspace,
                user,
                deviceSession,
                RecoveryEventType.CONFLICT_RESOLVED,
                conflict.getServerSnapshot(),
                resolvedSnapshot,
                details,
                now
        );

        return ConflictResponse.from(savedConflict, objectMapper);
    }

    private WorkspaceSnapshot resolveKeepServer(
            Workspace workspace,
            StateConflict conflict,
            int currentServerVersion
    ) {
        if (currentServerVersion > 0) {
            return workspaceSnapshotRepository
                    .findByWorkspaceIdAndServerVersion(workspace.getId(), currentServerVersion)
                    .or(() -> workspaceSnapshotRepository.findTopByWorkspaceIdOrderByServerVersionDescCreatedAtDesc(workspace.getId()))
                    .orElse(conflict.getServerSnapshot());
        }
        return conflict.getServerSnapshot();
    }

    private WorkspaceSnapshot createResolvedSnapshot(
            Workspace workspace,
            User user,
            DeviceSession deviceSession,
            String snapshotJson,
            Integer requestedSchemaVersion,
            String reason,
            int currentVersion,
            LocalDateTime now
    ) {
        int maxSnapshotVersion = workspaceSnapshotRepository
                .findMaxServerVersionByWorkspaceId(workspace.getId())
                .orElse(0);
        int nextVersion = Math.max(currentVersion, maxSnapshotVersion) + 1;

        int schemaVersion = requestedSchemaVersion != null
                ? requestedSchemaVersion
                : (workspace.getSchemaVersion() != null ? workspace.getSchemaVersion() : 1);

        WorkspaceSnapshot snapshot = new WorkspaceSnapshot();
        snapshot.setId(UUID.randomUUID());
        snapshot.setWorkspace(workspace);
        snapshot.setServerVersion(nextVersion);
        snapshot.setSchemaVersion(schemaVersion);
        snapshot.setSnapshotJson(snapshotJson);
        snapshot.setReason(reason);
        snapshot.setCreatedByUser(user);
        snapshot.setDeviceSession(deviceSession);
        snapshot.setCreatedAt(now);

        workspace.setCurrentServerVersion(nextVersion);
        workspace.setSchemaVersion(schemaVersion);
        workspace.setUpdatedAt(now);

        try {
            workspaceRepository.save(workspace);
            return workspaceSnapshotRepository.save(snapshot);
        } catch (DataIntegrityViolationException ex) {
            throw new ConflictException("Conflict resolution collided with a concurrent workspace update");
        }
    }

    private static String normalizeConflictStatus(String rawStatus) {
        String candidate = rawStatus.trim().toUpperCase(Locale.ROOT);
        try {
            return ConflictStatus.valueOf(candidate).name();
        } catch (IllegalArgumentException ex) {
            throw new BadRequestException("Invalid conflict status; expected OPEN or RESOLVED");
        }
    }
}

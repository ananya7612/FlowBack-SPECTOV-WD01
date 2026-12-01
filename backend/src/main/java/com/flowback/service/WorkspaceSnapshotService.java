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
import com.flowback.exception.UnauthorizedException;
import com.flowback.repository.DeviceSessionRepository;
import com.flowback.repository.UserRepository;
import com.flowback.repository.WorkspaceMemberRepository;
import com.flowback.repository.WorkspaceRepository;
import com.flowback.repository.WorkspaceSnapshotRepository;
import com.flowback.security.AuthenticatedPrincipal;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageRequest;
import org.springframework.security.access.AccessDeniedException;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.core.JacksonException;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

import java.time.LocalDateTime;
import java.time.ZoneOffset;
import java.util.List;
import java.util.UUID;

@Service
public class WorkspaceSnapshotService {

    private static final String DEFAULT_REASON = "manual";

    private final WorkspaceRepository workspaceRepository;
    private final WorkspaceMemberRepository workspaceMemberRepository;
    private final WorkspaceSnapshotRepository workspaceSnapshotRepository;
    private final UserRepository userRepository;
    private final DeviceSessionRepository deviceSessionRepository;
    private final ObjectMapper objectMapper;

    public WorkspaceSnapshotService(
            WorkspaceRepository workspaceRepository,
            WorkspaceMemberRepository workspaceMemberRepository,
            WorkspaceSnapshotRepository workspaceSnapshotRepository,
            UserRepository userRepository,
            DeviceSessionRepository deviceSessionRepository,
            ObjectMapper objectMapper
    ) {
        this.workspaceRepository = workspaceRepository;
        this.workspaceMemberRepository = workspaceMemberRepository;
        this.workspaceSnapshotRepository = workspaceSnapshotRepository;
        this.userRepository = userRepository;
        this.deviceSessionRepository = deviceSessionRepository;
        this.objectMapper = objectMapper;
    }

    @Transactional
    public WorkspaceSnapshotResponse createSnapshot(
            AuthenticatedPrincipal principal,
            UUID workspaceId,
            CreateSnapshotRequest request
    ) {
        User user = requireActiveUser(principal);

        Workspace workspace = workspaceRepository.findByIdForUpdate(workspaceId)
                .orElseThrow(() -> new ResourceNotFoundException("Workspace not found"));

        WorkspaceMember membership = findMembershipOrThrow(workspaceId, user.getId());
        WorkspaceRole role = parseRoleOrDeny(membership.getRole());
        if (!role.canEdit()) {
            throw new AccessDeniedException("Only workspace OWNER or EDITOR can create snapshots");
        }

        if (request.id() != null && workspaceSnapshotRepository.existsById(request.id())) {
            throw new ConflictException("A snapshot with this ID already exists");
        }

        String normalizedSnapshotJson = normalizeSnapshotJson(request.snapshotJson());
        String reason = normalizeReason(request.reason());

        int currentVersion = workspace.getCurrentServerVersion() != null
                ? workspace.getCurrentServerVersion()
                : 0;
        int maxSnapshotVersion = workspaceSnapshotRepository
                .findMaxServerVersionByWorkspaceId(workspaceId)
                .orElse(0);
        int nextServerVersion = Math.max(currentVersion, maxSnapshotVersion) + 1;

        int schemaVersion = request.schemaVersion() != null
                ? request.schemaVersion()
                : (workspace.getSchemaVersion() != null ? workspace.getSchemaVersion() : 1);

        DeviceSession deviceSession = principal.deviceSessionId() != null
                ? deviceSessionRepository.findByIdAndUserId(principal.deviceSessionId(), user.getId())
                        .orElse(null)
                : null;

        LocalDateTime now = LocalDateTime.now(ZoneOffset.UTC);

        WorkspaceSnapshot snapshot = new WorkspaceSnapshot();
        snapshot.setId(request.id() != null ? request.id() : UUID.randomUUID());
        snapshot.setWorkspace(workspace);
        snapshot.setServerVersion(nextServerVersion);
        snapshot.setSchemaVersion(schemaVersion);
        snapshot.setSnapshotJson(normalizedSnapshotJson);
        snapshot.setReason(reason);
        snapshot.setCreatedByUser(user);
        snapshot.setDeviceSession(deviceSession);
        snapshot.setCreatedAt(now);

        workspace.setCurrentServerVersion(nextServerVersion);
        workspace.setUpdatedAt(now);

        try {
            workspaceRepository.save(workspace);
            WorkspaceSnapshot saved = workspaceSnapshotRepository.save(snapshot);
            return WorkspaceSnapshotResponse.from(saved, objectMapper);
        } catch (DataIntegrityViolationException ex) {
            throw new ConflictException("Snapshot version or identifier conflicts with an existing snapshot");
        }
    }

    @Transactional(readOnly = true)
    public PagedResponse<WorkspaceSnapshotResponse> listSnapshots(
            AuthenticatedPrincipal principal,
            UUID workspaceId,
            int page,
            int size
    ) {
        User user = requireActiveUser(principal);
        requireReadableWorkspace(workspaceId, user.getId());

        Page<WorkspaceSnapshot> snapshotPage = workspaceSnapshotRepository
                .findAllByWorkspaceIdOrderByServerVersionDescCreatedAtDesc(
                        workspaceId,
                        PageRequest.of(page, size)
                );

        List<WorkspaceSnapshotResponse> items = snapshotPage.getContent().stream()
                .map(snapshot -> WorkspaceSnapshotResponse.from(snapshot, objectMapper))
                .toList();

        return new PagedResponse<>(
                items,
                snapshotPage.getNumber(),
                snapshotPage.getSize(),
                snapshotPage.getTotalElements(),
                snapshotPage.getTotalPages()
        );
    }

    @Transactional(readOnly = true)
    public WorkspaceSnapshotResponse getLatestSnapshot(
            AuthenticatedPrincipal principal,
            UUID workspaceId
    ) {
        User user = requireActiveUser(principal);
        requireReadableWorkspace(workspaceId, user.getId());

        WorkspaceSnapshot latest = workspaceSnapshotRepository
                .findTopByWorkspaceIdOrderByServerVersionDescCreatedAtDesc(workspaceId)
                .orElseThrow(() -> new ResourceNotFoundException("No snapshots found for this workspace"));

        return WorkspaceSnapshotResponse.from(latest, objectMapper);
    }

    @Transactional(readOnly = true)
    public WorkspaceSnapshotResponse getSnapshotById(
            AuthenticatedPrincipal principal,
            UUID workspaceId,
            UUID snapshotId
    ) {
        User user = requireActiveUser(principal);
        requireReadableWorkspace(workspaceId, user.getId());

        WorkspaceSnapshot snapshot = workspaceSnapshotRepository
                .findByIdAndWorkspaceId(snapshotId, workspaceId)
                .orElseThrow(() -> new ResourceNotFoundException("Snapshot not found in this workspace"));

        return WorkspaceSnapshotResponse.from(snapshot, objectMapper);
    }

    @Transactional(readOnly = true)
    public WorkspaceSnapshotResponse getSnapshotByVersion(
            AuthenticatedPrincipal principal,
            UUID workspaceId,
            Integer version
    ) {
        User user = requireActiveUser(principal);
        requireReadableWorkspace(workspaceId, user.getId());

        WorkspaceSnapshot snapshot = workspaceSnapshotRepository
                .findByWorkspaceIdAndServerVersion(workspaceId, version)
                .orElseThrow(() -> new ResourceNotFoundException("Snapshot version not found for this workspace"));

        return WorkspaceSnapshotResponse.from(snapshot, objectMapper);
    }

    private User requireActiveUser(AuthenticatedPrincipal principal) {
        if (principal == null || principal.userId() == null) {
            throw new UnauthorizedException("Authentication is required");
        }
        User user = userRepository.findById(principal.userId())
                .orElseThrow(() -> new UnauthorizedException("Authenticated user not found"));
        if (!user.isActive()) {
            throw new UnauthorizedException("User account is inactive");
        }
        return user;
    }

    private void requireReadableWorkspace(UUID workspaceId, UUID userId) {
        if (!workspaceRepository.existsById(workspaceId)) {
            throw new ResourceNotFoundException("Workspace not found");
        }
        WorkspaceMember membership = findMembershipOrThrow(workspaceId, userId);
        WorkspaceRole role = parseRoleOrDeny(membership.getRole());
        if (!role.canRead()) {
            throw new AccessDeniedException("Insufficient permissions to view snapshots for this workspace");
        }
    }

    private WorkspaceMember findMembershipOrThrow(UUID workspaceId, UUID userId) {
        return workspaceMemberRepository.findByWorkspaceIdAndUserId(workspaceId, userId)
                .orElseThrow(() -> new AccessDeniedException("You do not have access to this workspace"));
    }

    private WorkspaceRole parseRoleOrDeny(String rawRole) {
        return WorkspaceRole.fromValue(rawRole)
                .orElseThrow(() -> new AccessDeniedException("Invalid workspace membership role"));
    }

    private String normalizeSnapshotJson(JsonNode snapshotNode) {
        if (snapshotNode == null || snapshotNode.isNull()) {
            throw new BadRequestException("snapshotJson must not be null");
        }

        JsonNode resolvedNode = snapshotNode;
        if (snapshotNode.isString()) {
            String rawText = snapshotNode.asString();
            if (rawText == null || rawText.isBlank()) {
                throw new BadRequestException("snapshotJson must not be blank");
            }
            try {
                resolvedNode = objectMapper.readTree(rawText);
            } catch (JacksonException ex) {
                throw new BadRequestException("snapshotJson must contain valid JSON");
            }
        }

        if (resolvedNode == null || !resolvedNode.isObject()) {
            throw new BadRequestException("snapshotJson must be a valid JSON object");
        }

        try {
            return objectMapper.writeValueAsString(resolvedNode);
        } catch (JacksonException ex) {
            throw new BadRequestException("snapshotJson could not be serialized");
        }
    }

    private static String normalizeReason(String rawReason) {
        if (rawReason == null) {
            return DEFAULT_REASON;
        }
        String trimmed = rawReason.trim();
        return trimmed.isEmpty() ? DEFAULT_REASON : trimmed;
    }
}

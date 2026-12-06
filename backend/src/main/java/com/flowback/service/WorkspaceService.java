
package com.flowback.service;

import com.flowback.dto.workspace.CreateWorkspaceRequest;
import com.flowback.dto.workspace.PagedResponse;
import com.flowback.dto.workspace.UpdateWorkspaceRequest;
import com.flowback.dto.workspace.WorkspaceResponse;
import com.flowback.entity.User;
import com.flowback.entity.Workspace;
import com.flowback.entity.WorkspaceMember;
import com.flowback.entity.WorkspaceRole;
import com.flowback.exception.ConflictException;
import com.flowback.exception.ResourceNotFoundException;
import com.flowback.exception.UnauthorizedException;
import com.flowback.repository.RecoveryEventRepository;
import com.flowback.repository.StateConflictRepository;
import com.flowback.repository.SyncOperationRepository;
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

import java.time.LocalDateTime;
import java.time.ZoneOffset;
import java.util.List;
import java.util.UUID;

@Service
public class WorkspaceService {

    private static final String DEFAULT_DASHBOARD_ID = "business-analyst";

    private final WorkspaceRepository workspaceRepository;
    private final WorkspaceMemberRepository workspaceMemberRepository;
    private final UserRepository userRepository;
    private final WorkspaceSnapshotRepository workspaceSnapshotRepository;
    private final SyncOperationRepository syncOperationRepository;
    private final StateConflictRepository stateConflictRepository;
    private final RecoveryEventRepository recoveryEventRepository;

    public WorkspaceService(
            WorkspaceRepository workspaceRepository,
            WorkspaceMemberRepository workspaceMemberRepository,
            UserRepository userRepository,
            WorkspaceSnapshotRepository workspaceSnapshotRepository,
            SyncOperationRepository syncOperationRepository,
            StateConflictRepository stateConflictRepository,
            RecoveryEventRepository recoveryEventRepository) {
        this.workspaceRepository = workspaceRepository;
        this.workspaceMemberRepository = workspaceMemberRepository;
        this.userRepository = userRepository;
        this.workspaceSnapshotRepository = workspaceSnapshotRepository;
        this.syncOperationRepository = syncOperationRepository;
        this.stateConflictRepository = stateConflictRepository;
        this.recoveryEventRepository = recoveryEventRepository;
    }

    @Transactional
    public WorkspaceResponse createWorkspace(
            AuthenticatedPrincipal principal,
            CreateWorkspaceRequest request) {
        User user = requireActiveUser(principal);

        if (request.id() != null && workspaceRepository.existsById(request.id())) {
            throw new ConflictException("A workspace with this ID already exists");
        }

        LocalDateTime now = LocalDateTime.now(ZoneOffset.UTC);

        Workspace workspace = new Workspace();
        workspace.setId(request.id() != null ? request.id() : UUID.randomUUID());
        workspace.setName(request.name().trim());

        String dashboardId = blankToNull(request.dashboardId());
        workspace.setDashboardId(
                dashboardId != null ? dashboardId : DEFAULT_DASHBOARD_ID);

        workspace.setClientSlug(blankToNull(request.clientSlug()));
        workspace.setCurrentServerVersion(0);
        workspace.setSchemaVersion(
                request.schemaVersion() != null ? request.schemaVersion() : 1);
        workspace.setCreatedAt(now);
        workspace.setUpdatedAt(now);

        try {
            Workspace savedWorkspace = workspaceRepository.save(workspace);

            WorkspaceMember ownerMembership = new WorkspaceMember();
            ownerMembership.setId(UUID.randomUUID());
            ownerMembership.setWorkspace(savedWorkspace);
            ownerMembership.setUser(user);
            ownerMembership.setRole(WorkspaceRole.OWNER.name());
            ownerMembership.setCreatedAt(now);
            workspaceMemberRepository.save(ownerMembership);

            return WorkspaceResponse.from(savedWorkspace, WorkspaceRole.OWNER.name());

        } catch (DataIntegrityViolationException ex) {
            throw new ConflictException("Workspace conflicts with an existing record");
        }
    }

    @Transactional(readOnly = true)
    public PagedResponse<WorkspaceResponse> listWorkspaces(
            AuthenticatedPrincipal principal,
            int page,
            int size) {
        requireActiveUser(principal);

        Page<WorkspaceMember> memberships = workspaceMemberRepository.findAllByUserIdWithWorkspace(
                principal.userId(),
                PageRequest.of(page, size));

        List<WorkspaceResponse> items = memberships.getContent().stream()
                .map(member -> WorkspaceResponse.from(
                        member.getWorkspace(),
                        WorkspaceRole.fromValue(member.getRole())
                                .map(Enum::name)
                                .orElse(member.getRole())))
                .toList();

        return new PagedResponse<>(
                items,
                memberships.getNumber(),
                memberships.getSize(),
                memberships.getTotalElements(),
                memberships.getTotalPages());
    }

    @Transactional(readOnly = true)
    public WorkspaceResponse getWorkspace(
            AuthenticatedPrincipal principal,
            UUID workspaceId) {
        requireActiveUser(principal);

        Workspace workspace = findWorkspaceOrThrow(workspaceId);
        WorkspaceMember membership = findMembershipOrThrow(workspaceId, principal.userId());
        WorkspaceRole role = parseRoleOrDeny(membership.getRole());

        if (!role.canRead()) {
            throw new AccessDeniedException(
                    "Insufficient permissions to view this workspace");
        }

        return WorkspaceResponse.from(workspace, role.name());
    }

    @Transactional
    public WorkspaceResponse updateWorkspace(
            AuthenticatedPrincipal principal,
            UUID workspaceId,
            UpdateWorkspaceRequest request) {
        requireActiveUser(principal);

        Workspace workspace = findWorkspaceOrThrow(workspaceId);
        WorkspaceMember membership = findMembershipOrThrow(workspaceId, principal.userId());
        WorkspaceRole role = parseRoleOrDeny(membership.getRole());

        if (!role.canEdit()) {
            throw new AccessDeniedException(
                    "Only workspace OWNER or EDITOR can modify workspace details");
        }

        workspace.setName(request.name().trim());

        String dashboardId = blankToNull(request.dashboardId());
        if (dashboardId != null) {
            workspace.setDashboardId(dashboardId);
        }

        workspace.setClientSlug(blankToNull(request.clientSlug()));

        if (request.schemaVersion() != null) {
            workspace.setSchemaVersion(request.schemaVersion());
        }

        workspace.setUpdatedAt(LocalDateTime.now(ZoneOffset.UTC));

        try {
            Workspace saved = workspaceRepository.save(workspace);
            return WorkspaceResponse.from(saved, role.name());

        } catch (DataIntegrityViolationException ex) {
            throw new ConflictException(
                    "Workspace update conflicts with an existing record");
        }
    }

    @Transactional
    public void deleteWorkspace(
            AuthenticatedPrincipal principal,
            UUID workspaceId) {
        requireActiveUser(principal);

        Workspace workspace = findWorkspaceOrThrow(workspaceId);
        WorkspaceMember membership = findMembershipOrThrow(workspaceId, principal.userId());
        WorkspaceRole role = parseRoleOrDeny(membership.getRole());

        if (!role.canManage()) {
            throw new AccessDeniedException(
                    "Only workspace OWNER can delete this workspace");
        }

        recoveryEventRepository.deleteAllByWorkspaceId(workspaceId);
        stateConflictRepository.deleteAllByWorkspaceId(workspaceId);
        syncOperationRepository.deleteAllByWorkspaceId(workspaceId);
        workspaceSnapshotRepository.deleteAllByWorkspaceId(workspaceId);
        workspaceMemberRepository.deleteAllByWorkspaceId(workspaceId);
        workspaceRepository.delete(workspace);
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

    private Workspace findWorkspaceOrThrow(UUID workspaceId) {
        return workspaceRepository.findById(workspaceId)
                .orElseThrow(() -> new ResourceNotFoundException("Workspace not found"));
    }

    private WorkspaceMember findMembershipOrThrow(UUID workspaceId, UUID userId) {
        return workspaceMemberRepository
                .findByWorkspaceIdAndUserId(workspaceId, userId)
                .orElseThrow(() -> new AccessDeniedException(
                        "You do not have access to this workspace"));
    }

    private WorkspaceRole parseRoleOrDeny(String rawRole) {
        return WorkspaceRole.fromValue(rawRole)
                .orElseThrow(() -> new AccessDeniedException(
                        "Invalid workspace membership role"));
    }

    private static String blankToNull(String value) {
        if (value == null) {
            return null;
        }

        String trimmed = value.trim();
        return trimmed.isEmpty() ? null : trimmed;
    }
}

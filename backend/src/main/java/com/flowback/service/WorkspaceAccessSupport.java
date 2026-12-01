package com.flowback.service;

import com.flowback.entity.DeviceSession;
import com.flowback.entity.User;
import com.flowback.entity.Workspace;
import com.flowback.entity.WorkspaceMember;
import com.flowback.entity.WorkspaceRole;
import com.flowback.exception.BadRequestException;
import com.flowback.exception.ResourceNotFoundException;
import com.flowback.exception.UnauthorizedException;
import com.flowback.repository.DeviceSessionRepository;
import com.flowback.repository.UserRepository;
import com.flowback.repository.WorkspaceMemberRepository;
import com.flowback.repository.WorkspaceRepository;
import com.flowback.security.AuthenticatedPrincipal;
import org.springframework.security.access.AccessDeniedException;
import org.springframework.stereotype.Component;
import tools.jackson.core.JacksonException;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

import java.util.UUID;

@Component
public class WorkspaceAccessSupport {

    private final UserRepository userRepository;
    private final DeviceSessionRepository deviceSessionRepository;
    private final WorkspaceRepository workspaceRepository;
    private final WorkspaceMemberRepository workspaceMemberRepository;
    private final ObjectMapper objectMapper;

    public WorkspaceAccessSupport(
            UserRepository userRepository,
            DeviceSessionRepository deviceSessionRepository,
            WorkspaceRepository workspaceRepository,
            WorkspaceMemberRepository workspaceMemberRepository,
            ObjectMapper objectMapper
    ) {
        this.userRepository = userRepository;
        this.deviceSessionRepository = deviceSessionRepository;
        this.workspaceRepository = workspaceRepository;
        this.workspaceMemberRepository = workspaceMemberRepository;
        this.objectMapper = objectMapper;
    }

    public User requireActiveUser(AuthenticatedPrincipal principal) {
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

    public DeviceSession resolveDeviceSession(AuthenticatedPrincipal principal, User user) {
        if (principal == null || principal.deviceSessionId() == null) {
            return null;
        }
        return deviceSessionRepository.findByIdAndUserId(principal.deviceSessionId(), user.getId())
                .orElse(null);
    }

    public Workspace lockWritableWorkspace(UUID workspaceId, UUID userId, String actionDescription) {
        Workspace workspace = workspaceRepository.findByIdForUpdate(workspaceId)
                .orElseThrow(() -> new ResourceNotFoundException("Workspace not found"));

        WorkspaceMember membership = findMembershipOrThrow(workspaceId, userId);
        WorkspaceRole role = parseRoleOrDeny(membership.getRole());
        if (!role.canEdit()) {
            throw new AccessDeniedException("Only workspace OWNER or EDITOR can " + actionDescription);
        }
        return workspace;
    }

    public void requireReadableWorkspace(UUID workspaceId, UUID userId, String resourceDescription) {
        if (!workspaceRepository.existsById(workspaceId)) {
            throw new ResourceNotFoundException("Workspace not found");
        }
        WorkspaceMember membership = findMembershipOrThrow(workspaceId, userId);
        WorkspaceRole role = parseRoleOrDeny(membership.getRole());
        if (!role.canRead()) {
            throw new AccessDeniedException("Insufficient permissions to view " + resourceDescription);
        }
    }

    public JsonNode normalizeJsonObjectNode(JsonNode rawNode, String fieldName) {
        if (rawNode == null || rawNode.isNull()) {
            throw new BadRequestException(fieldName + " must not be null");
        }

        JsonNode resolvedNode = rawNode;
        if (rawNode.isString()) {
            String rawText = rawNode.asString();
            if (rawText == null || rawText.isBlank()) {
                throw new BadRequestException(fieldName + " must not be blank");
            }
            try {
                resolvedNode = objectMapper.readTree(rawText);
            } catch (JacksonException ex) {
                throw new BadRequestException(fieldName + " must contain valid JSON");
            }
        }

        if (resolvedNode == null || !resolvedNode.isObject()) {
            throw new BadRequestException(fieldName + " must be a valid JSON object");
        }

        return resolvedNode;
    }

    public String writeJson(Object value) {
        try {
            return objectMapper.writeValueAsString(value);
        } catch (JacksonException ex) {
            throw new IllegalStateException("Failed to serialize JSON payload", ex);
        }
    }

    public JsonNode readJson(String rawJson) {
        try {
            return objectMapper.readTree(rawJson);
        } catch (JacksonException ex) {
            throw new IllegalStateException("Stored JSON payload is invalid", ex);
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
}

package com.flowback.service;

import com.flowback.dto.recovery.RecoveryEventResponse;
import com.flowback.dto.workspace.PagedResponse;
import com.flowback.entity.DeviceSession;
import com.flowback.entity.RecoveryEvent;
import com.flowback.entity.RecoveryEventType;
import com.flowback.entity.User;
import com.flowback.entity.Workspace;
import com.flowback.entity.WorkspaceSnapshot;
import com.flowback.repository.RecoveryEventRepository;
import com.flowback.security.AuthenticatedPrincipal;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageRequest;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.ObjectMapper;

import java.time.LocalDateTime;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Map;
import java.util.UUID;

@Service
public class RecoveryEventService {

    private final RecoveryEventRepository recoveryEventRepository;
    private final WorkspaceAccessSupport accessSupport;
    private final ObjectMapper objectMapper;

    public RecoveryEventService(
            RecoveryEventRepository recoveryEventRepository,
            WorkspaceAccessSupport accessSupport,
            ObjectMapper objectMapper
    ) {
        this.recoveryEventRepository = recoveryEventRepository;
        this.accessSupport = accessSupport;
        this.objectMapper = objectMapper;
    }

    @Transactional
    public RecoveryEvent recordEvent(
            Workspace workspace,
            User actorUser,
            DeviceSession deviceSession,
            RecoveryEventType eventType,
            WorkspaceSnapshot sourceSnapshot,
            WorkspaceSnapshot targetSnapshot,
            Map<String, Object> details,
            LocalDateTime occurredAt
    ) {
        RecoveryEvent event = new RecoveryEvent();
        event.setId(UUID.randomUUID());
        event.setWorkspace(workspace);
        event.setActorUser(actorUser);
        event.setDeviceSession(deviceSession);
        event.setEventType(eventType.name());
        event.setSourceSnapshot(sourceSnapshot);
        event.setTargetSnapshot(targetSnapshot);
        event.setDetailsJson(details != null ? accessSupport.writeJson(details) : null);
        event.setCreatedAt(occurredAt != null ? occurredAt : LocalDateTime.now(ZoneOffset.UTC));
        return recoveryEventRepository.save(event);
    }

    @Transactional(readOnly = true)
    public PagedResponse<RecoveryEventResponse> listRecoveryEvents(
            AuthenticatedPrincipal principal,
            UUID workspaceId,
            int page,
            int size
    ) {
        User user = accessSupport.requireActiveUser(principal);
        accessSupport.requireReadableWorkspace(workspaceId, user.getId(), "recovery events for this workspace");

        Page<RecoveryEvent> eventsPage = recoveryEventRepository
                .findAllByWorkspaceIdOrderByCreatedAtDesc(workspaceId, PageRequest.of(page, size));

        List<RecoveryEventResponse> items = eventsPage.getContent().stream()
                .map(event -> RecoveryEventResponse.from(event, objectMapper))
                .toList();

        return new PagedResponse<>(
                items,
                eventsPage.getNumber(),
                eventsPage.getSize(),
                eventsPage.getTotalElements(),
                eventsPage.getTotalPages()
        );
    }
}

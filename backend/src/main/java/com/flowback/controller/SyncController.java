package com.flowback.controller;

import com.flowback.dto.sync.SyncRequest;
import com.flowback.dto.sync.SyncResponse;
import com.flowback.security.AuthenticatedPrincipal;
import com.flowback.service.SyncService;
import jakarta.validation.Valid;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.util.UUID;

@RestController
@RequestMapping("/api/v1/workspaces/{workspaceId}/sync")
public class SyncController {

    private final SyncService syncService;

    public SyncController(SyncService syncService) {
        this.syncService = syncService;
    }

    @PostMapping
    public ResponseEntity<SyncResponse> synchronize(
            @AuthenticationPrincipal AuthenticatedPrincipal principal,
            @PathVariable UUID workspaceId,
            @Valid @RequestBody SyncRequest request
    ) {
        SyncResponse response = syncService.synchronize(principal, workspaceId, request);
        int statusCode = response.responseStatus() != null ? response.responseStatus() : 200;
        return ResponseEntity.status(statusCode).body(response);
    }
}

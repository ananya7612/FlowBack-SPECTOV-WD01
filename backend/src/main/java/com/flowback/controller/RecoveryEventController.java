package com.flowback.controller;

import com.flowback.dto.recovery.RecoveryEventResponse;
import com.flowback.dto.workspace.PagedResponse;
import com.flowback.security.AuthenticatedPrincipal;
import com.flowback.service.RecoveryEventService;
import jakarta.validation.constraints.Max;
import jakarta.validation.constraints.Min;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.validation.annotation.Validated;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.util.UUID;

@Validated
@RestController
@RequestMapping("/api/v1/workspaces/{workspaceId}/recovery-events")
public class RecoveryEventController {

    private final RecoveryEventService recoveryEventService;

    public RecoveryEventController(RecoveryEventService recoveryEventService) {
        this.recoveryEventService = recoveryEventService;
    }

    @GetMapping
    public ResponseEntity<PagedResponse<RecoveryEventResponse>> listRecoveryEvents(
            @AuthenticationPrincipal AuthenticatedPrincipal principal,
            @PathVariable UUID workspaceId,
            @RequestParam(defaultValue = "0") @Min(0) int page,
            @RequestParam(defaultValue = "20") @Min(1) @Max(100) int size
    ) {
        return ResponseEntity.ok(
                recoveryEventService.listRecoveryEvents(principal, workspaceId, page, size)
        );
    }
}

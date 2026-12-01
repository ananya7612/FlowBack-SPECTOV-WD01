package com.flowback.controller;

import com.flowback.dto.conflict.ConflictResponse;
import com.flowback.dto.conflict.ResolveConflictRequest;
import com.flowback.dto.workspace.PagedResponse;
import com.flowback.security.AuthenticatedPrincipal;
import com.flowback.service.ConflictService;
import jakarta.validation.Valid;
import jakarta.validation.constraints.Max;
import jakarta.validation.constraints.Min;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.validation.annotation.Validated;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.util.UUID;

@Validated
@RestController
@RequestMapping("/api/v1/workspaces/{workspaceId}/conflicts")
public class ConflictController {

    private final ConflictService conflictService;

    public ConflictController(ConflictService conflictService) {
        this.conflictService = conflictService;
    }

    @GetMapping
    public ResponseEntity<PagedResponse<ConflictResponse>> listConflicts(
            @AuthenticationPrincipal AuthenticatedPrincipal principal,
            @PathVariable UUID workspaceId,
            @RequestParam(required = false) String status,
            @RequestParam(defaultValue = "0") @Min(0) int page,
            @RequestParam(defaultValue = "20") @Min(1) @Max(100) int size
    ) {
        return ResponseEntity.ok(
                conflictService.listConflicts(principal, workspaceId, status, page, size)
        );
    }

    @GetMapping("/{conflictId}")
    public ResponseEntity<ConflictResponse> getConflict(
            @AuthenticationPrincipal AuthenticatedPrincipal principal,
            @PathVariable UUID workspaceId,
            @PathVariable UUID conflictId
    ) {
        return ResponseEntity.ok(
                conflictService.getConflict(principal, workspaceId, conflictId)
        );
    }

    @PostMapping("/{conflictId}/resolve")
    public ResponseEntity<ConflictResponse> resolveConflict(
            @AuthenticationPrincipal AuthenticatedPrincipal principal,
            @PathVariable UUID workspaceId,
            @PathVariable UUID conflictId,
            @Valid @RequestBody ResolveConflictRequest request
    ) {
        return ResponseEntity.ok(
                conflictService.resolveConflict(principal, workspaceId, conflictId, request)
        );
    }
}

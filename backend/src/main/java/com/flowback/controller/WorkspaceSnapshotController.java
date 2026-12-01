package com.flowback.controller;

import com.flowback.dto.snapshot.CreateSnapshotRequest;
import com.flowback.dto.snapshot.WorkspaceSnapshotResponse;
import com.flowback.dto.workspace.PagedResponse;
import com.flowback.security.AuthenticatedPrincipal;
import com.flowback.service.WorkspaceSnapshotService;
import jakarta.validation.Valid;
import jakarta.validation.constraints.Max;
import jakarta.validation.constraints.Min;
import org.springframework.http.HttpStatus;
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
@RequestMapping("/api/v1/workspaces/{workspaceId}/snapshots")
public class WorkspaceSnapshotController {

    private final WorkspaceSnapshotService workspaceSnapshotService;

    public WorkspaceSnapshotController(WorkspaceSnapshotService workspaceSnapshotService) {
        this.workspaceSnapshotService = workspaceSnapshotService;
    }

    @PostMapping
    public ResponseEntity<WorkspaceSnapshotResponse> createSnapshot(
            @AuthenticationPrincipal AuthenticatedPrincipal principal,
            @PathVariable UUID workspaceId,
            @Valid @RequestBody CreateSnapshotRequest request
    ) {
        WorkspaceSnapshotResponse created =
                workspaceSnapshotService.createSnapshot(principal, workspaceId, request);
        return ResponseEntity.status(HttpStatus.CREATED).body(created);
    }

    @GetMapping
    public ResponseEntity<PagedResponse<WorkspaceSnapshotResponse>> listSnapshots(
            @AuthenticationPrincipal AuthenticatedPrincipal principal,
            @PathVariable UUID workspaceId,
            @RequestParam(defaultValue = "0") @Min(0) int page,
            @RequestParam(defaultValue = "20") @Min(1) @Max(100) int size
    ) {
        return ResponseEntity.ok(
                workspaceSnapshotService.listSnapshots(principal, workspaceId, page, size)
        );
    }

    @GetMapping("/latest")
    public ResponseEntity<WorkspaceSnapshotResponse> getLatestSnapshot(
            @AuthenticationPrincipal AuthenticatedPrincipal principal,
            @PathVariable UUID workspaceId
    ) {
        return ResponseEntity.ok(workspaceSnapshotService.getLatestSnapshot(principal, workspaceId));
    }

    @GetMapping("/version/{version}")
    public ResponseEntity<WorkspaceSnapshotResponse> getSnapshotByVersion(
            @AuthenticationPrincipal AuthenticatedPrincipal principal,
            @PathVariable UUID workspaceId,
            @PathVariable @Min(1) Integer version
    ) {
        return ResponseEntity.ok(
                workspaceSnapshotService.getSnapshotByVersion(principal, workspaceId, version)
        );
    }

    @GetMapping("/{snapshotId}")
    public ResponseEntity<WorkspaceSnapshotResponse> getSnapshotById(
            @AuthenticationPrincipal AuthenticatedPrincipal principal,
            @PathVariable UUID workspaceId,
            @PathVariable UUID snapshotId
    ) {
        return ResponseEntity.ok(
                workspaceSnapshotService.getSnapshotById(principal, workspaceId, snapshotId)
        );
    }
}

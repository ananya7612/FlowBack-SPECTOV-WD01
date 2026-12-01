package com.flowback.dto.sync;

import com.flowback.dto.conflict.ConflictResponse;
import com.flowback.dto.snapshot.WorkspaceSnapshotResponse;

import java.time.LocalDateTime;
import java.util.UUID;

public record SyncResponse(
        UUID syncOperationId,
        UUID workspaceId,
        String idempotencyKey,
        String outcome,
        Integer responseStatus,
        Integer baseServerVersion,
        Integer localRevision,
        Integer resultingServerVersion,
        Integer schemaVersion,
        UUID snapshotId,
        WorkspaceSnapshotResponse snapshot,
        ConflictResponse conflict,
        LocalDateTime createdAt
) {
}

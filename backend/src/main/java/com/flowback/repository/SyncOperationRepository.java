package com.flowback.repository;

import com.flowback.entity.SyncOperation;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

import java.util.List;
import java.util.Optional;
import java.util.UUID;

public interface SyncOperationRepository extends JpaRepository<SyncOperation, UUID> {

    Optional<SyncOperation> findByWorkspaceIdAndIdempotencyKey(UUID workspaceId, String idempotencyKey);

    List<SyncOperation> findAllByWorkspaceIdOrderByCreatedAtDesc(UUID workspaceId);

    @Modifying(clearAutomatically = true, flushAutomatically = true)
    @Query("delete from SyncOperation op where op.workspace.id = :workspaceId")
    void deleteAllByWorkspaceId(@Param("workspaceId") UUID workspaceId);
}

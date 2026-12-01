package com.flowback.repository;

import com.flowback.entity.StateConflict;
import jakarta.persistence.LockModeType;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Lock;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

import java.util.List;
import java.util.Optional;
import java.util.UUID;

public interface StateConflictRepository extends JpaRepository<StateConflict, UUID> {

    Optional<StateConflict> findByIdAndWorkspaceId(UUID id, UUID workspaceId);

    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query("select c from StateConflict c where c.id = :conflictId and c.workspace.id = :workspaceId")
    Optional<StateConflict> findByIdAndWorkspaceIdForUpdate(
            @Param("conflictId") UUID conflictId,
            @Param("workspaceId") UUID workspaceId
    );

    Optional<StateConflict> findBySyncOperationId(UUID syncOperationId);

    Page<StateConflict> findAllByWorkspaceIdOrderByCreatedAtDesc(UUID workspaceId, Pageable pageable);

    Page<StateConflict> findAllByWorkspaceIdAndStatusOrderByCreatedAtDesc(
            UUID workspaceId,
            String status,
            Pageable pageable
    );

    List<StateConflict> findAllByWorkspaceIdOrderByCreatedAtDesc(UUID workspaceId);

    List<StateConflict> findAllByWorkspaceIdAndStatusOrderByCreatedAtDesc(UUID workspaceId, String status);

    @Modifying(clearAutomatically = true, flushAutomatically = true)
    @Query("delete from StateConflict c where c.workspace.id = :workspaceId")
    void deleteAllByWorkspaceId(@Param("workspaceId") UUID workspaceId);
}

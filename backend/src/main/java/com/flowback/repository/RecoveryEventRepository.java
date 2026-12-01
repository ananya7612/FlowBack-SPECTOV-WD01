package com.flowback.repository;

import com.flowback.entity.RecoveryEvent;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

import java.util.List;
import java.util.UUID;

public interface RecoveryEventRepository extends JpaRepository<RecoveryEvent, UUID> {

    List<RecoveryEvent> findAllByWorkspaceIdOrderByCreatedAtDesc(UUID workspaceId);

    Page<RecoveryEvent> findAllByWorkspaceIdOrderByCreatedAtDesc(UUID workspaceId, Pageable pageable);

    @Modifying(clearAutomatically = true, flushAutomatically = true)
    @Query("delete from RecoveryEvent e where e.workspace.id = :workspaceId")
    void deleteAllByWorkspaceId(@Param("workspaceId") UUID workspaceId);
}

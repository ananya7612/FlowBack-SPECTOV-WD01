package com.flowback.repository;

import com.flowback.entity.WorkspaceSnapshot;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

import java.util.List;
import java.util.Optional;
import java.util.UUID;

public interface WorkspaceSnapshotRepository extends JpaRepository<WorkspaceSnapshot, UUID> {

    Optional<WorkspaceSnapshot> findByWorkspaceIdAndServerVersion(UUID workspaceId, Integer serverVersion);

    Optional<WorkspaceSnapshot> findByIdAndWorkspaceId(UUID id, UUID workspaceId);

    Optional<WorkspaceSnapshot> findTopByWorkspaceIdOrderByServerVersionDescCreatedAtDesc(UUID workspaceId);

    Page<WorkspaceSnapshot> findAllByWorkspaceIdOrderByServerVersionDescCreatedAtDesc(
            UUID workspaceId,
            Pageable pageable
    );

    List<WorkspaceSnapshot> findAllByWorkspaceIdOrderByServerVersionDesc(UUID workspaceId);

    @Query("select max(s.serverVersion) from WorkspaceSnapshot s where s.workspace.id = :workspaceId")
    Optional<Integer> findMaxServerVersionByWorkspaceId(@Param("workspaceId") UUID workspaceId);

    @Modifying(clearAutomatically = true, flushAutomatically = true)
    @Query("delete from WorkspaceSnapshot s where s.workspace.id = :workspaceId")
    void deleteAllByWorkspaceId(@Param("workspaceId") UUID workspaceId);
}

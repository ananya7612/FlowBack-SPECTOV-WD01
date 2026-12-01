package com.flowback.repository;

import com.flowback.entity.Workspace;
import jakarta.persistence.LockModeType;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Lock;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

import java.util.List;
import java.util.Optional;
import java.util.UUID;

public interface WorkspaceRepository extends JpaRepository<Workspace, UUID> {

    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query("select w from Workspace w where w.id = :workspaceId")
    Optional<Workspace> findByIdForUpdate(@Param("workspaceId") UUID workspaceId);

    @Query("""
            select w
            from Workspace w
            join WorkspaceMember m on m.workspace.id = w.id
            where m.user.id = :userId
            order by w.updatedAt desc
            """)
    List<Workspace> findAllAccessibleByUserId(@Param("userId") UUID userId);

    @Query("""
            select w
            from Workspace w
            join WorkspaceMember m on m.workspace.id = w.id
            where w.id = :workspaceId and m.user.id = :userId
            """)
    Optional<Workspace> findByIdAndMemberUserId(
            @Param("workspaceId") UUID workspaceId,
            @Param("userId") UUID userId
    );
}

package com.flowback.repository;

import com.flowback.entity.WorkspaceMember;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

import java.util.List;
import java.util.Optional;
import java.util.UUID;

public interface WorkspaceMemberRepository extends JpaRepository<WorkspaceMember, UUID> {

    Optional<WorkspaceMember> findByWorkspaceIdAndUserId(UUID workspaceId, UUID userId);

    List<WorkspaceMember> findAllByUserId(UUID userId);

    @Query(
            value = """
                    select m
                    from WorkspaceMember m
                    join fetch m.workspace w
                    where m.user.id = :userId
                    order by w.updatedAt desc
                    """,
            countQuery = """
                    select count(m)
                    from WorkspaceMember m
                    where m.user.id = :userId
                    """
    )
    Page<WorkspaceMember> findAllByUserIdWithWorkspace(@Param("userId") UUID userId, Pageable pageable);

    boolean existsByWorkspaceIdAndUserId(UUID workspaceId, UUID userId);

    @Modifying(clearAutomatically = true, flushAutomatically = true)
    @Query("delete from WorkspaceMember m where m.workspace.id = :workspaceId")
    void deleteAllByWorkspaceId(@Param("workspaceId") UUID workspaceId);
}

package com.flowback.repository;

import com.flowback.entity.DeviceSession;
import jakarta.persistence.LockModeType;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Lock;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

import java.util.List;
import java.util.Optional;
import java.util.UUID;

public interface DeviceSessionRepository extends JpaRepository<DeviceSession, UUID> {

    List<DeviceSession> findAllByUserId(UUID userId);

    Optional<DeviceSession> findByIdAndUserId(UUID id, UUID userId);

    @Query("""
            select ds
            from DeviceSession ds
            join fetch ds.user u
            where ds.id = :sessionId and u.id = :userId
            """)
    Optional<DeviceSession> findByIdAndUserIdWithUser(
            @Param("sessionId") UUID sessionId,
            @Param("userId") UUID userId
    );

    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query("""
            select ds
            from DeviceSession ds
            where ds.refreshTokenHash = :tokenHash
               or ds.previousRefreshTokenHash = :tokenHash
            """)
    Optional<DeviceSession> findByAnyRefreshTokenHashForUpdate(@Param("tokenHash") String tokenHash);
}

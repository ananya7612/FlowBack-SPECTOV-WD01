package com.flowback.entity;

import com.flowback.repository.DeviceSessionRepository;
import com.flowback.repository.RecoveryEventRepository;
import com.flowback.repository.StateConflictRepository;
import com.flowback.repository.SyncOperationRepository;
import com.flowback.repository.UserRepository;
import com.flowback.repository.WorkspaceMemberRepository;
import com.flowback.repository.WorkspaceRepository;
import com.flowback.repository.WorkspaceSnapshotRepository;
import jakarta.persistence.Column;
import jakarta.persistence.GeneratedValue;
import jakarta.persistence.JoinColumn;
import jakarta.persistence.Table;
import org.hibernate.annotations.JdbcTypeCode;
import org.hibernate.type.SqlTypes;
import org.junit.jupiter.api.Test;

import java.lang.reflect.Field;
import java.time.LocalDateTime;
import java.util.Arrays;
import java.util.Set;
import java.util.UUID;
import java.util.stream.Collectors;

import static org.assertj.core.api.Assertions.assertThat;

class EntitySchemaMappingTest {

    @Test
    void preservesClientAssignedUuidAndGeneratesFallbackWhenMissing() {
        UUID clientId = UUID.fromString("11111111-2222-3333-4444-555555555555");
        Workspace withClientId = new Workspace();
        withClientId.setId(clientId);
        withClientId.onCreate();

        assertThat(withClientId.getId()).isEqualTo(clientId);
        assertThat(withClientId.isNew()).isTrue();
        withClientId.markNotNew();
        assertThat(withClientId.isNew()).isFalse();

        Workspace withoutId = new Workspace();
        withoutId.onCreate();
        assertThat(withoutId.getId()).isNotNull();
        assertThat(withoutId.getCreatedAt()).isNotNull();
        assertThat(withoutId.getUpdatedAt()).isNotNull();
    }

    @Test
    void baseUuidEntityUsesChar36WithoutGeneratedValueOverwrite() throws Exception {
        Field idField = BaseUuidEntity.class.getDeclaredField("id");
        Column column = idField.getAnnotation(Column.class);
        JdbcTypeCode jdbcType = idField.getAnnotation(JdbcTypeCode.class);

        assertThat(idField.getAnnotation(GeneratedValue.class)).isNull();
        assertThat(jdbcType.value()).isEqualTo(SqlTypes.CHAR);
        assertThat(column.length()).isEqualTo(36);
        assertThat(column.columnDefinition()).isEqualTo("CHAR(36)");
    }

    @Test
    void mapsAllEightTablesWithExpectedColumnsAndJsonTypes() throws Exception {
        assertThat(User.class.getAnnotation(Table.class).name()).isEqualTo("users");
        assertThat(Workspace.class.getAnnotation(Table.class).name()).isEqualTo("workspaces");
        assertThat(WorkspaceMember.class.getAnnotation(Table.class).name()).isEqualTo("workspace_members");
        assertThat(DeviceSession.class.getAnnotation(Table.class).name()).isEqualTo("device_sessions");
        assertThat(WorkspaceSnapshot.class.getAnnotation(Table.class).name()).isEqualTo("workspace_snapshots");
        assertThat(SyncOperation.class.getAnnotation(Table.class).name()).isEqualTo("sync_operations");
        assertThat(StateConflict.class.getAnnotation(Table.class).name()).isEqualTo("state_conflicts");
        assertThat(RecoveryEvent.class.getAnnotation(Table.class).name()).isEqualTo("recovery_events");

        // Workspaces must NOT have a direct user_id column
        Set<String> workspaceJoinCols = Arrays.stream(Workspace.class.getDeclaredFields())
                .filter(f -> f.isAnnotationPresent(JoinColumn.class))
                .map(f -> f.getAnnotation(JoinColumn.class).name())
                .collect(Collectors.toSet());
        assertThat(workspaceJoinCols).doesNotContain("user_id");

        // INT columns mapped to Java Integer, not Long
        assertThat(Workspace.class.getDeclaredField("currentServerVersion").getType()).isEqualTo(Integer.class);
        assertThat(Workspace.class.getDeclaredField("schemaVersion").getType()).isEqualTo(Integer.class);
        assertThat(WorkspaceSnapshot.class.getDeclaredField("serverVersion").getType()).isEqualTo(Integer.class);
        assertThat(WorkspaceSnapshot.class.getDeclaredField("schemaVersion").getType()).isEqualTo(Integer.class);
        assertThat(SyncOperation.class.getDeclaredField("baseServerVersion").getType()).isEqualTo(Integer.class);
        assertThat(SyncOperation.class.getDeclaredField("localRevision").getType()).isEqualTo(Integer.class);
        assertThat(SyncOperation.class.getDeclaredField("resultingServerVersion").getType()).isEqualTo(Integer.class);
        assertThat(SyncOperation.class.getDeclaredField("responseStatus").getType()).isEqualTo(Integer.class);
        assertThat(StateConflict.class.getDeclaredField("baseServerVersion").getType()).isEqualTo(Integer.class);
        assertThat(StateConflict.class.getDeclaredField("serverVersion").getType()).isEqualTo(Integer.class);

        // Timestamps use LocalDateTime
        assertThat(User.class.getDeclaredField("createdAt").getType()).isEqualTo(LocalDateTime.class);
        assertThat(Workspace.class.getDeclaredField("updatedAt").getType()).isEqualTo(LocalDateTime.class);
        assertThat(StateConflict.class.getDeclaredField("resolvedAt").getType()).isEqualTo(LocalDateTime.class);

        // JSON columns use SqlTypes.JSON
        assertJsonField(WorkspaceSnapshot.class, "snapshotJson", "snapshot_json", false);
        assertJsonField(SyncOperation.class, "responsePayloadJson", "response_payload_json", true);
        assertJsonField(StateConflict.class, "clientSnapshotJson", "client_snapshot_json", false);
        assertJsonField(RecoveryEvent.class, "detailsJson", "details_json", true);
    }

    @Test
    void mapsExactDeviceSessionColumnsAndRelationships() throws Exception {
        assertJoinColumn(DeviceSession.class, "user", "user_id", false);
        assertColumn(DeviceSession.class, "refreshTokenHash", "refresh_token_hash", true, 255, String.class);
        assertColumn(DeviceSession.class, "previousRefreshTokenHash", "previous_refresh_token_hash", true, 255, String.class);
        assertColumn(DeviceSession.class, "deviceLabel", "device_label", true, 120, String.class);
        assertColumn(DeviceSession.class, "lastSeenAt", "last_seen_at", false, null, LocalDateTime.class);
        assertColumn(DeviceSession.class, "expiresAt", "expires_at", false, null, LocalDateTime.class);
        assertColumn(DeviceSession.class, "revokedAt", "revoked_at", true, null, LocalDateTime.class);
        assertColumn(DeviceSession.class, "revokedReason", "revoked_reason", true, 64, String.class);
        assertColumn(DeviceSession.class, "createdAt", "created_at", false, null, LocalDateTime.class);
    }

    @Test
    void mapsExactRecoveryEventColumnsAndRelationships() throws Exception {
        assertJoinColumn(RecoveryEvent.class, "workspace", "workspace_id", false);
        assertJoinColumn(RecoveryEvent.class, "actorUser", "actor_user_id", false);
        assertJoinColumn(RecoveryEvent.class, "deviceSession", "device_session_id", true);
        assertColumn(RecoveryEvent.class, "eventType", "event_type", false, 32, String.class);
        assertJoinColumn(RecoveryEvent.class, "sourceSnapshot", "source_snapshot_id", true);
        assertJoinColumn(RecoveryEvent.class, "targetSnapshot", "target_snapshot_id", true);
        assertJsonField(RecoveryEvent.class, "detailsJson", "details_json", true);
        assertColumn(RecoveryEvent.class, "createdAt", "created_at", false, null, LocalDateTime.class);

        Set<String> recoveryJoinCols = Arrays.stream(RecoveryEvent.class.getDeclaredFields())
                .filter(f -> f.isAnnotationPresent(JoinColumn.class))
                .map(f -> f.getAnnotation(JoinColumn.class).name())
                .collect(Collectors.toSet());
        assertThat(recoveryJoinCols).doesNotContain("user_id", "snapshot_id");
    }

    @Test
    void repositoriesExposeExpectedLookupMethods() throws Exception {
        assertThat(UserRepository.class.getMethod("findByEmail", String.class)).isNotNull();
        assertThat(WorkspaceMemberRepository.class.getMethod("findByWorkspaceIdAndUserId", UUID.class, UUID.class)).isNotNull();
        assertThat(WorkspaceRepository.class.getMethod("findAllAccessibleByUserId", UUID.class)).isNotNull();
        assertThat(WorkspaceSnapshotRepository.class.getMethod("findByWorkspaceIdAndServerVersion", UUID.class, Integer.class)).isNotNull();
        assertThat(SyncOperationRepository.class.getMethod("findByWorkspaceIdAndIdempotencyKey", UUID.class, String.class)).isNotNull();
        assertThat(DeviceSessionRepository.class.getMethod("findAllByUserId", UUID.class)).isNotNull();
        assertThat(RecoveryEventRepository.class.getMethod("findAllByWorkspaceIdOrderByCreatedAtDesc", UUID.class)).isNotNull();
        assertThat(StateConflictRepository.class.getMethod("findAllByWorkspaceIdOrderByCreatedAtDesc", UUID.class)).isNotNull();
    }

    private void assertColumn(
            Class<?> clazz,
            String fieldName,
            String expectedColumnName,
            boolean expectedNullable,
            Integer expectedLength,
            Class<?> expectedType
    ) throws Exception {
        Field field = clazz.getDeclaredField(fieldName);
        Column column = field.getAnnotation(Column.class);
        assertThat(field.getType()).isEqualTo(expectedType);
        assertThat(column).isNotNull();
        assertThat(column.name()).isEqualTo(expectedColumnName);
        assertThat(column.nullable()).isEqualTo(expectedNullable);
        if (expectedLength != null) {
            assertThat(column.length()).isEqualTo(expectedLength);
        }
    }

    private void assertJoinColumn(
            Class<?> clazz,
            String fieldName,
            String expectedJoinColumnName,
            boolean expectedNullable
    ) throws Exception {
        Field field = clazz.getDeclaredField(fieldName);
        JoinColumn joinColumn = field.getAnnotation(JoinColumn.class);
        assertThat(joinColumn).isNotNull();
        assertThat(joinColumn.name()).isEqualTo(expectedJoinColumnName);
        assertThat(joinColumn.nullable()).isEqualTo(expectedNullable);
    }

    private void assertJsonField(
            Class<?> clazz,
            String fieldName,
            String expectedColName,
            boolean expectedNullable
    ) throws Exception {
        Field field = clazz.getDeclaredField(fieldName);
        JdbcTypeCode jdbcType = field.getAnnotation(JdbcTypeCode.class);
        Column column = field.getAnnotation(Column.class);
        assertThat(jdbcType).isNotNull();
        assertThat(jdbcType.value()).isEqualTo(SqlTypes.JSON);
        assertThat(column.name()).isEqualTo(expectedColName);
        assertThat(column.nullable()).isEqualTo(expectedNullable);
    }
}

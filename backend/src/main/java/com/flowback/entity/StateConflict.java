package com.flowback.entity;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.FetchType;
import jakarta.persistence.JoinColumn;
import jakarta.persistence.ManyToOne;
import jakarta.persistence.PrePersist;
import jakarta.persistence.Table;
import org.hibernate.annotations.JdbcTypeCode;
import org.hibernate.type.SqlTypes;

import java.time.LocalDateTime;
import java.time.ZoneOffset;

@Entity
@Table(name = "state_conflicts")
public class StateConflict extends BaseUuidEntity {

    @ManyToOne(fetch = FetchType.LAZY, optional = false)
    @JoinColumn(name = "workspace_id", nullable = false)
    private Workspace workspace;

    @ManyToOne(fetch = FetchType.LAZY)
    @JoinColumn(name = "sync_operation_id")
    private SyncOperation syncOperation;

    @Column(name = "base_server_version")
    private Integer baseServerVersion;

    @Column(name = "server_version", nullable = false)
    private Integer serverVersion;

    @ManyToOne(fetch = FetchType.LAZY)
    @JoinColumn(name = "server_snapshot_id")
    private WorkspaceSnapshot serverSnapshot;

    @JdbcTypeCode(SqlTypes.JSON)
    @Column(name = "client_snapshot_json", nullable = false, columnDefinition = "json")
    private String clientSnapshotJson;

    @Column(name = "status", nullable = false)
    private String status;

    @Column(name = "resolution_strategy")
    private String resolutionStrategy;

    @ManyToOne(fetch = FetchType.LAZY)
    @JoinColumn(name = "resolved_snapshot_id")
    private WorkspaceSnapshot resolvedSnapshot;

    @ManyToOne(fetch = FetchType.LAZY)
    @JoinColumn(name = "resolved_by_user_id")
    private User resolvedByUser;

    @Column(name = "created_at", nullable = false, updatable = false)
    private LocalDateTime createdAt;

    @Column(name = "resolved_at")
    private LocalDateTime resolvedAt;

    @PrePersist
    void onCreate() {
        ensureId();
        if (this.createdAt == null) {
            this.createdAt = LocalDateTime.now(ZoneOffset.UTC);
        }
    }

    public Workspace getWorkspace() {
        return workspace;
    }

    public void setWorkspace(Workspace workspace) {
        this.workspace = workspace;
    }

    public SyncOperation getSyncOperation() {
        return syncOperation;
    }

    public void setSyncOperation(SyncOperation syncOperation) {
        this.syncOperation = syncOperation;
    }

    public Integer getBaseServerVersion() {
        return baseServerVersion;
    }

    public void setBaseServerVersion(Integer baseServerVersion) {
        this.baseServerVersion = baseServerVersion;
    }

    public Integer getServerVersion() {
        return serverVersion;
    }

    public void setServerVersion(Integer serverVersion) {
        this.serverVersion = serverVersion;
    }

    public WorkspaceSnapshot getServerSnapshot() {
        return serverSnapshot;
    }

    public void setServerSnapshot(WorkspaceSnapshot serverSnapshot) {
        this.serverSnapshot = serverSnapshot;
    }

    public String getClientSnapshotJson() {
        return clientSnapshotJson;
    }

    public void setClientSnapshotJson(String clientSnapshotJson) {
        this.clientSnapshotJson = clientSnapshotJson;
    }

    public String getStatus() {
        return status;
    }

    public void setStatus(String status) {
        this.status = status;
    }

    public String getResolutionStrategy() {
        return resolutionStrategy;
    }

    public void setResolutionStrategy(String resolutionStrategy) {
        this.resolutionStrategy = resolutionStrategy;
    }

    public WorkspaceSnapshot getResolvedSnapshot() {
        return resolvedSnapshot;
    }

    public void setResolvedSnapshot(WorkspaceSnapshot resolvedSnapshot) {
        this.resolvedSnapshot = resolvedSnapshot;
    }

    public User getResolvedByUser() {
        return resolvedByUser;
    }

    public void setResolvedByUser(User resolvedByUser) {
        this.resolvedByUser = resolvedByUser;
    }

    public LocalDateTime getCreatedAt() {
        return createdAt;
    }

    public void setCreatedAt(LocalDateTime createdAt) {
        this.createdAt = createdAt;
    }

    public LocalDateTime getResolvedAt() {
        return resolvedAt;
    }

    public void setResolvedAt(LocalDateTime resolvedAt) {
        this.resolvedAt = resolvedAt;
    }
}

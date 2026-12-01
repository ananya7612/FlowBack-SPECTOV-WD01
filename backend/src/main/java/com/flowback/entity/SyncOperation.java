package com.flowback.entity;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.FetchType;
import jakarta.persistence.JoinColumn;
import jakarta.persistence.ManyToOne;
import jakarta.persistence.PrePersist;
import jakarta.persistence.Table;
import jakarta.persistence.UniqueConstraint;
import org.hibernate.annotations.JdbcTypeCode;
import org.hibernate.type.SqlTypes;

import java.time.LocalDateTime;
import java.time.ZoneOffset;

@Entity
@Table(
        name = "sync_operations",
        uniqueConstraints = @UniqueConstraint(columnNames = {"workspace_id", "idempotency_key"})
)
public class SyncOperation extends BaseUuidEntity {

    @ManyToOne(fetch = FetchType.LAZY, optional = false)
    @JoinColumn(name = "workspace_id", nullable = false)
    private Workspace workspace;

    @Column(name = "idempotency_key", nullable = false)
    private String idempotencyKey;

    @ManyToOne(fetch = FetchType.LAZY, optional = false)
    @JoinColumn(name = "user_id", nullable = false)
    private User user;

    @ManyToOne(fetch = FetchType.LAZY)
    @JoinColumn(name = "device_session_id")
    private DeviceSession deviceSession;

    @Column(name = "base_server_version")
    private Integer baseServerVersion;

    @Column(name = "local_revision")
    private Integer localRevision;

    @Column(name = "resulting_server_version")
    private Integer resultingServerVersion;

    @ManyToOne(fetch = FetchType.LAZY)
    @JoinColumn(name = "snapshot_id")
    private WorkspaceSnapshot snapshot;

    @Column(name = "outcome", nullable = false)
    private String outcome;

    @Column(name = "response_status")
    private Integer responseStatus;

    @JdbcTypeCode(SqlTypes.JSON)
    @Column(name = "response_payload_json", columnDefinition = "json")
    private String responsePayloadJson;

    @Column(name = "created_at", nullable = false, updatable = false)
    private LocalDateTime createdAt;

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

    public String getIdempotencyKey() {
        return idempotencyKey;
    }

    public void setIdempotencyKey(String idempotencyKey) {
        this.idempotencyKey = idempotencyKey;
    }

    public User getUser() {
        return user;
    }

    public void setUser(User user) {
        this.user = user;
    }

    public DeviceSession getDeviceSession() {
        return deviceSession;
    }

    public void setDeviceSession(DeviceSession deviceSession) {
        this.deviceSession = deviceSession;
    }

    public Integer getBaseServerVersion() {
        return baseServerVersion;
    }

    public void setBaseServerVersion(Integer baseServerVersion) {
        this.baseServerVersion = baseServerVersion;
    }

    public Integer getLocalRevision() {
        return localRevision;
    }

    public void setLocalRevision(Integer localRevision) {
        this.localRevision = localRevision;
    }

    public Integer getResultingServerVersion() {
        return resultingServerVersion;
    }

    public void setResultingServerVersion(Integer resultingServerVersion) {
        this.resultingServerVersion = resultingServerVersion;
    }

    public WorkspaceSnapshot getSnapshot() {
        return snapshot;
    }

    public void setSnapshot(WorkspaceSnapshot snapshot) {
        this.snapshot = snapshot;
    }

    public String getOutcome() {
        return outcome;
    }

    public void setOutcome(String outcome) {
        this.outcome = outcome;
    }

    public Integer getResponseStatus() {
        return responseStatus;
    }

    public void setResponseStatus(Integer responseStatus) {
        this.responseStatus = responseStatus;
    }

    public String getResponsePayloadJson() {
        return responsePayloadJson;
    }

    public void setResponsePayloadJson(String responsePayloadJson) {
        this.responsePayloadJson = responsePayloadJson;
    }

    public LocalDateTime getCreatedAt() {
        return createdAt;
    }

    public void setCreatedAt(LocalDateTime createdAt) {
        this.createdAt = createdAt;
    }
}

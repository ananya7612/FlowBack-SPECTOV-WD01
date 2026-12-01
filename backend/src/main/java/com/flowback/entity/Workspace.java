package com.flowback.entity;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.PrePersist;
import jakarta.persistence.PreUpdate;
import jakarta.persistence.Table;

import java.time.LocalDateTime;
import java.time.ZoneOffset;

/**
 * Maps to flowback_db.workspaces. Workspace ownership/membership is represented
 * through workspace_members rather than a direct user_id column.
 */
@Entity
@Table(name = "workspaces")
public class Workspace extends BaseUuidEntity {

    @Column(name = "name", nullable = false)
    private String name;

    @Column(name = "dashboard_id")
    private String dashboardId;

    @Column(name = "client_slug")
    private String clientSlug;

    @Column(name = "current_server_version", nullable = false)
    private Integer currentServerVersion = 0;

    @Column(name = "schema_version", nullable = false)
    private Integer schemaVersion = 1;

    @Column(name = "created_at", nullable = false, updatable = false)
    private LocalDateTime createdAt;

    @Column(name = "updated_at", nullable = false)
    private LocalDateTime updatedAt;

    @PrePersist
    void onCreate() {
        ensureId();
        LocalDateTime now = LocalDateTime.now(ZoneOffset.UTC);
        if (this.createdAt == null) {
            this.createdAt = now;
        }
        if (this.updatedAt == null) {
            this.updatedAt = now;
        }
        if (this.currentServerVersion == null) {
            this.currentServerVersion = 0;
        }
        if (this.schemaVersion == null) {
            this.schemaVersion = 1;
        }
    }

    @PreUpdate
    void onUpdate() {
        this.updatedAt = LocalDateTime.now(ZoneOffset.UTC);
    }

    public String getName() {
        return name;
    }

    public void setName(String name) {
        this.name = name;
    }

    public String getDashboardId() {
        return dashboardId;
    }

    public void setDashboardId(String dashboardId) {
        this.dashboardId = dashboardId;
    }

    public String getClientSlug() {
        return clientSlug;
    }

    public void setClientSlug(String clientSlug) {
        this.clientSlug = clientSlug;
    }

    public Integer getCurrentServerVersion() {
        return currentServerVersion;
    }

    public void setCurrentServerVersion(Integer currentServerVersion) {
        this.currentServerVersion = currentServerVersion;
    }

    public Integer getSchemaVersion() {
        return schemaVersion;
    }

    public void setSchemaVersion(Integer schemaVersion) {
        this.schemaVersion = schemaVersion;
    }

    public LocalDateTime getCreatedAt() {
        return createdAt;
    }

    public void setCreatedAt(LocalDateTime createdAt) {
        this.createdAt = createdAt;
    }

    public LocalDateTime getUpdatedAt() {
        return updatedAt;
    }

    public void setUpdatedAt(LocalDateTime updatedAt) {
        this.updatedAt = updatedAt;
    }
}

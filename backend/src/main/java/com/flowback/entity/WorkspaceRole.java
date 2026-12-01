package com.flowback.entity;

import java.util.Locale;
import java.util.Optional;

public enum WorkspaceRole {
    OWNER,
    EDITOR,
    VIEWER;

    public boolean canRead() {
        return true;
    }

    public boolean canEdit() {
        return this == OWNER || this == EDITOR;
    }

    public boolean canManage() {
        return this == OWNER;
    }

    public static Optional<WorkspaceRole> fromValue(String value) {
        if (value == null || value.isBlank()) {
            return Optional.empty();
        }
        try {
            return Optional.of(WorkspaceRole.valueOf(value.trim().toUpperCase(Locale.ROOT)));
        } catch (IllegalArgumentException ex) {
            return Optional.empty();
        }
    }
}

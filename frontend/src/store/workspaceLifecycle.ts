type WorkspaceDeletedListener = (workspaceId: string) => void
type WorkspaceCatalogSyncedListener = (validWorkspaceIds: Set<string>) => void

const workspaceDeletedListeners = new Set<WorkspaceDeletedListener>()
const workspaceCatalogSyncedListeners =
    new Set<WorkspaceCatalogSyncedListener>()
const deletedWorkspaceIds = new Set<string>()

export function onWorkspaceDeleted(
    listener: WorkspaceDeletedListener
): () => void {
    workspaceDeletedListeners.add(listener)
    return () => {
        workspaceDeletedListeners.delete(listener)
    }
}

export function onWorkspaceCatalogSynced(
    listener: WorkspaceCatalogSyncedListener
): () => void {
    workspaceCatalogSyncedListeners.add(listener)
    return () => {
        workspaceCatalogSyncedListeners.delete(listener)
    }
}

export function isWorkspaceDeleted(workspaceId: string): boolean {
    return deletedWorkspaceIds.has(workspaceId)
}

export function markWorkspaceDeleted(workspaceId: string): void {
    deletedWorkspaceIds.add(workspaceId)
}

export function clearWorkspaceDeleted(workspaceId: string): void {
    deletedWorkspaceIds.delete(workspaceId)
}

export function clearAllDeletedWorkspaces(): void {
    deletedWorkspaceIds.clear()
}

export function emitWorkspaceDeleted(workspaceId: string): void {
    deletedWorkspaceIds.add(workspaceId)
    for (const listener of workspaceDeletedListeners) {
        listener(workspaceId)
    }
}

export function emitWorkspaceCatalogSynced(
    validWorkspaceIds: Set<string>
): void {
    for (const listener of workspaceCatalogSyncedListeners) {
        listener(validWorkspaceIds)
    }
}

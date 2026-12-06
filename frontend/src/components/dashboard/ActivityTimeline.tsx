import { Clock, Save, RotateCcw, FolderPlus } from 'lucide-react'
import {
    useWorkspaceStore,
    WORKSPACES_STORAGE_KEY,
} from '../../store/workspaceStore'
import {
    STATE_ENGINE_STORAGE_KEY,
    useWorkspaceStateStore,
} from '../../store/workspaceStateStore'
import {
    selectKeyStatus,
    useStorageStatusStore,
} from '../../store/storageStatusStore'

interface ActivityItem {
    id: string
    title: string
    subtitle: string
    timestamp: string
    icon: typeof Save
}

function ActivityTimeline() {
    const workspaces = useWorkspaceStore((state) => state.workspaces)
    const snapshots = useWorkspaceStateStore((state) => state.snapshots)
    const workspacesHydrated = useStorageStatusStore(
        (state) => selectKeyStatus(state, WORKSPACES_STORAGE_KEY).hasHydrated
    )
    const stateHydrated = useStorageStatusStore(
        (state) => selectKeyStatus(state, STATE_ENGINE_STORAGE_KEY).hasHydrated
    )

    const hasHydrated = workspacesHydrated && stateHydrated

    const workspaceNameById = new Map(
        workspaces.map((workspace) => [workspace.id, workspace.name])
    )

    const snapshotActivities: ActivityItem[] = snapshots
        .slice(0, 4)
        .map((snapshot) => ({
            id: `snap-${snapshot.id}`,
            title:
                snapshot.reason === 'pre-restore'
                    ? 'Pre-restore safety backup created'
                    : snapshot.syncStatus === 'synced' && snapshot.serverVersion
                      ? `Snapshot v${snapshot.serverVersion} synced`
                      : 'Snapshot saved locally',
            subtitle:
                workspaceNameById.get(snapshot.workspaceId) ??
                'Workspace snapshot',
            timestamp: new Date(snapshot.createdAt).toLocaleString(),
            icon: snapshot.reason === 'pre-restore' ? RotateCcw : Save,
        }))

    const createdWorkspaceActivities: ActivityItem[] = workspaces
        .filter(
            (workspace) =>
                !workspace.isDemo && workspace.updatedAt.includes('T')
        )
        .slice(0, 2)
        .map((workspace) => ({
            id: `ws-${workspace.id}`,
            title:
                workspace.syncStatus === 'synced'
                    ? 'Workspace synced'
                    : 'Workspace created locally',
            subtitle: workspace.name,
            timestamp: new Date(workspace.updatedAt).toLocaleString(),
            icon: FolderPlus,
        }))

    const activities = [...snapshotActivities, ...createdWorkspaceActivities].slice(
        0,
        5
    )

    return (
        <div className="rounded-xl border border-slate-200 bg-white p-5">
            <h3 className="mb-5 font-semibold text-slate-900">
                Recent Local Activity
            </h3>

            {!hasHydrated ? (
                <p className="text-sm text-slate-500">Loading activity...</p>
            ) : activities.length === 0 ? (
                <p className="text-sm text-slate-500">
                    No local snapshots or new workspaces yet. Open a workspace
                    and save a snapshot to record activity here.
                </p>
            ) : (
                <div className="space-y-5">
                    {activities.map((activity) => {
                        const Icon = activity.icon

                        return (
                            <div key={activity.id} className="flex gap-3">
                                <div className="rounded-lg bg-indigo-50 p-2 text-indigo-600">
                                    <Icon size={18} />
                                </div>

                                <div>
                                    <p className="text-sm font-medium text-slate-800">
                                        {activity.title}
                                    </p>
                                    <p className="text-xs text-slate-600">
                                        {activity.subtitle}
                                    </p>
                                    <p className="mt-1 flex items-center gap-1 text-xs text-slate-500">
                                        <Clock size={12} aria-hidden="true" />
                                        {activity.timestamp}
                                    </p>
                                </div>
                            </div>
                        )
                    })}
                </div>
            )}
        </div>
    )
}

export default ActivityTimeline

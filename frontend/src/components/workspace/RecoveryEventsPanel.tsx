import { AlertTriangle, Clock, History, RefreshCw } from 'lucide-react'
import type { RecoveryEventResponse } from '../../api/types'
import { useWorkspaceStateStore } from '../../store/workspaceStateStore'

const EMPTY_EVENTS: RecoveryEventResponse[] = []

interface RecoveryEventsPanelProps {
    workspaceId: string
    isOnline: boolean
}

function getEventDisplayMeta(event: RecoveryEventResponse): {
    label: string
    badgeClass: string
    summary: string
} {
    const details = event.detailsJson ?? {}
    const baseVersion =
        typeof details.baseServerVersion === 'number'
            ? details.baseServerVersion
            : null
    const resultingVersion =
        typeof details.resultingServerVersion === 'number'
            ? details.resultingServerVersion
            : null
    const serverVersion =
        typeof details.serverVersion === 'number'
            ? details.serverVersion
            : null
    const previousVersion =
        typeof details.previousServerVersion === 'number'
            ? details.previousServerVersion
            : null
    const resolvedVersion =
        typeof details.resolvedServerVersion === 'number'
            ? details.resolvedServerVersion
            : null
    const localRevision =
        typeof details.localRevision === 'number'
            ? details.localRevision
            : null
    const strategy =
        typeof details.strategy === 'string' ? details.strategy : null

    if (event.eventType === 'SYNC_SUCCESS') {
        const versionRange =
            baseVersion !== null && resultingVersion !== null
                ? `Base v${baseVersion} → Server v${resultingVersion}`
                : resultingVersion !== null
                  ? `Server v${resultingVersion}`
                  : 'State synchronized to server'
        const revText =
            localRevision !== null ? ` · Revision #${localRevision}` : ''
        return {
            label: 'Sync Completed',
            badgeClass: 'bg-green-50 text-green-700',
            summary: `${versionRange}${revText}`,
        }
    }

    if (event.eventType === 'SYNC_CONFLICT') {
        const conflictVersions =
            baseVersion !== null && serverVersion !== null
                ? `Local base v${baseVersion} vs Server v${serverVersion}`
                : 'Concurrent state change detected'
        const revText =
            localRevision !== null ? ` · Revision #${localRevision}` : ''
        return {
            label: 'Sync Conflict',
            badgeClass: 'bg-red-50 text-red-700',
            summary: `${conflictVersions}${revText}`,
        }
    }

    if (event.eventType === 'CONFLICT_RESOLVED') {
        const strategyLabel = strategy
            ? strategy.replace('_', ' ').toLowerCase()
            : 'resolved'
        const versionText =
            previousVersion !== null && resolvedVersion !== null
                ? `v${previousVersion} → v${resolvedVersion}`
                : resolvedVersion !== null
                  ? `Resolved at v${resolvedVersion}`
                  : ''
        return {
            label: 'Conflict Resolved',
            badgeClass: 'bg-indigo-50 text-indigo-700',
            summary: versionText
                ? `Strategy: ${strategyLabel} · ${versionText}`
                : `Strategy: ${strategyLabel}`,
        }
    }

    const eventType =
        typeof event.eventType === 'string'
            ? event.eventType
            : 'RECOVERY_EVENT'

    return {
        label: eventType.replace(/_/g, ' '),
        badgeClass: 'bg-slate-100 text-slate-700',
        summary: event.targetSnapshotId
            ? `Snapshot ${event.targetSnapshotId.slice(0, 8)}`
            : 'Workspace recovery event',
    }
}

export function RecoveryEventsPanel({
    workspaceId,
    isOnline,
}: RecoveryEventsPanelProps) {
    const events = useWorkspaceStateStore(
        (state) => state.recoveryEventsByWorkspace[workspaceId] ?? EMPTY_EVENTS
    )
    const pagination = useWorkspaceStateStore(
        (state) => state.recoveryEventPaginationByWorkspace[workspaceId]
    )
    const isLoading = useWorkspaceStateStore(
        (state) => state.isLoadingRecoveryEvents
    )
    const error = useWorkspaceStateStore((state) => state.recoveryEventsError)
    const fetchRecoveryEventsRemote = useWorkspaceStateStore(
        (state) => state.fetchRecoveryEventsRemote
    )

    const hasMore =
        Boolean(pagination) &&
        pagination!.page + 1 < pagination!.totalPages

    return (
        <section
            aria-label="Recovery Event History"
            className="mt-8 rounded-xl border bg-white p-6 shadow-sm"
        >
            <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                    <History size={18} className="text-indigo-600" />
                    <h2 className="text-lg font-semibold text-slate-900">
                        Recovery Event History
                    </h2>
                </div>

                <button
                    type="button"
                    disabled={isLoading || !isOnline}
                    onClick={() =>
                        void fetchRecoveryEventsRemote(workspaceId, 0)
                    }
                    className="flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                >
                    <RefreshCw
                        size={13}
                        className={isLoading ? 'animate-spin' : ''}
                    />
                    Refresh Events
                </button>
            </div>

            {error && (
                <div
                    role="alert"
                    className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700"
                >
                    <div className="flex items-center gap-2">
                        <AlertTriangle size={14} />
                        <span>{error}</span>
                    </div>
                    <button
                        type="button"
                        disabled={isLoading || !isOnline}
                        onClick={() =>
                            void fetchRecoveryEventsRemote(workspaceId, 0)
                        }
                        className="rounded border border-red-300 bg-white px-2.5 py-1 font-medium text-red-700 hover:bg-red-50 disabled:opacity-50"
                    >
                        Retry
                    </button>
                </div>
            )}

            {isLoading && events.length === 0 ? (
                <p className="text-sm text-slate-500">
                    Loading recovery event history...
                </p>
            ) : !error && events.length === 0 ? (
                <p className="text-sm text-slate-500">
                    No recovery events recorded yet. Sync activity and conflict
                    resolutions will appear here.
                </p>
            ) : events.length > 0 ? (
                <>
                    <div className="space-y-3">
                        {events.map((event) => {
                            const meta = getEventDisplayMeta(event)
                            return (
                                <div
                                    key={event.id}
                                    className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-200 p-3.5"
                                >
                                    <div className="min-w-0 flex-1">
                                        <div className="flex flex-wrap items-center gap-2">
                                            <span
                                                className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${meta.badgeClass}`}
                                            >
                                                {meta.label}
                                            </span>
                                            {event.targetSnapshotId && (
                                                <span className="font-mono text-xs text-slate-400">
                                                    Target:{' '}
                                                    {event.targetSnapshotId.slice(
                                                        0,
                                                        8
                                                    )}
                                                </span>
                                            )}
                                        </div>
                                        <p className="mt-1 text-sm text-slate-800">
                                            {meta.summary}
                                        </p>
                                    </div>

                                    <div className="flex items-center gap-1 text-xs text-slate-400">
                                        <Clock size={12} />
                                        <span>
                                            {new Date(
                                                event.createdAt
                                            ).toLocaleString()}
                                        </span>
                                    </div>
                                </div>
                            )
                        })}
                    </div>

                    {pagination && (
                        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-3 text-xs text-slate-500">
                            <span>
                                Showing {events.length} of{' '}
                                {pagination.totalElements} recovery events
                            </span>

                            {hasMore && (
                                <button
                                    type="button"
                                    disabled={isLoading || !isOnline}
                                    onClick={() =>
                                        void fetchRecoveryEventsRemote(
                                            workspaceId,
                                            pagination.page + 1
                                        )
                                    }
                                    className="rounded-lg border border-slate-200 px-3 py-1.5 font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                                >
                                    {isLoading
                                        ? 'Loading...'
                                        : 'Load More Events'}
                                </button>
                            )}
                        </div>
                    )}
                </>
            ) : null}
        </section>
    )
}

import { FolderKanban, Clock, ArrowUpRight } from 'lucide-react'
import type { Workspace } from '../../store/workspaceStore'

interface Props {
    workspace: Workspace
    hasPendingSync?: boolean
    openConflictCount?: number
    onClick: () => void
}

function formatUpdatedAt(value: string): string {
    const parsed = Date.parse(value)
    if (!Number.isNaN(parsed) && value.includes('T')) {
        return `Updated ${new Date(parsed).toLocaleString()}`
    }
    return value.toLowerCase().includes('demo')
        ? value
        : `Updated ${value}`
}

function roleBadgeStyle(role?: string): string {
    if (role === 'OWNER') {
        return 'bg-indigo-50 text-indigo-700'
    }
    if (role === 'EDITOR') {
        return 'bg-emerald-50 text-emerald-700'
    }
    if (role === 'VIEWER') {
        return 'bg-slate-100 text-slate-600'
    }
    return 'bg-slate-100 text-slate-600'
}

function WorkspaceCard({
    workspace,
    hasPendingSync = false,
    openConflictCount = 0,
    onClick,
}: Props) {
    const showPending =
        hasPendingSync || workspace.syncStatus === 'pending'
    return (
        <button
            type="button"
            onClick={onClick}
            className="w-full rounded-xl border border-slate-200 bg-white p-5 text-left shadow-sm transition hover:-translate-y-1 hover:shadow-md"
        >
            <div className="flex items-start justify-between">
                <div className="rounded-lg bg-indigo-50 p-3 text-indigo-600">
                    <FolderKanban size={22} />
                </div>

                <div className="flex flex-wrap items-center justify-end gap-1.5">
                    {workspace.isDemo && (
                        <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-medium text-slate-600">
                            Demo
                        </span>
                    )}
                    {!workspace.isDemo && workspace.role && (
                        <span
                            className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${roleBadgeStyle(workspace.role)}`}
                        >
                            {workspace.role}
                        </span>
                    )}
                    {openConflictCount > 0 && (
                        <span className="rounded-full bg-red-50 px-2.5 py-0.5 text-xs font-medium text-red-700">
                            Conflict
                        </span>
                    )}
                    {showPending && (
                        <span className="rounded-full bg-amber-50 px-2.5 py-0.5 text-xs font-medium text-amber-700">
                            Pending sync
                        </span>
                    )}
                    <ArrowUpRight
                        className="text-slate-500"
                        size={20}
                        aria-hidden="true"
                    />
                </div>
            </div>

            <h3 className="mt-4 truncate font-semibold text-slate-900">
                {workspace.name}
            </h3>

            <p className="mt-1 truncate text-sm text-slate-600">
                {workspace.description}
            </p>

            <div className="mt-5 flex items-center justify-between gap-2 text-xs text-slate-500">
                <span className="flex min-w-0 items-center gap-1.5 truncate">
                    <Clock size={14} className="shrink-0" aria-hidden="true" />
                    <span className="truncate">
                        {formatUpdatedAt(workspace.updatedAt)}
                    </span>
                </span>
                {typeof workspace.currentServerVersion === 'number' && (
                    <span className="shrink-0 rounded bg-slate-100 px-1.5 py-0.5 font-medium text-slate-700">
                        v{workspace.currentServerVersion}
                    </span>
                )}
            </div>
        </button>
    )
}

export default WorkspaceCard

import { FolderKanban, Clock, ArrowUpRight } from 'lucide-react'
import type { Workspace } from '../../store/workspaceStore'

interface Props {
    workspace: Workspace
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

function WorkspaceCard({ workspace, onClick }: Props) {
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
                    {workspace.syncStatus === 'pending' && (
                        <span className="rounded-full bg-amber-50 px-2.5 py-0.5 text-xs font-medium text-amber-700">
                            Pending sync
                        </span>
                    )}
                    <ArrowUpRight className="text-slate-400" size={20} />
                </div>
            </div>

            <h3 className="mt-4 font-semibold text-slate-900">
                {workspace.name}
            </h3>

            <p className="mt-1 truncate text-sm text-slate-500">
                {workspace.description}
            </p>

            <div className="mt-5 flex items-center justify-between gap-2 text-xs text-slate-400">
                <span className="flex items-center gap-1.5">
                    <Clock size={14} />
                    {formatUpdatedAt(workspace.updatedAt)}
                </span>
                {typeof workspace.currentServerVersion === 'number' && (
                    <span className="rounded bg-slate-100 px-1.5 py-0.5 font-medium text-slate-600">
                        v{workspace.currentServerVersion}
                    </span>
                )}
            </div>
        </button>
    )
}

export default WorkspaceCard

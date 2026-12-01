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

function WorkspaceCard({ workspace, onClick }: Props) {
    return (
        <button
            onClick={onClick}
            className="w-full rounded-xl border border-slate-200 bg-white p-5 text-left shadow-sm transition hover:-translate-y-1 hover:shadow-md"
        >
            <div className="flex items-start justify-between">
                <div className="rounded-lg bg-indigo-50 p-3 text-indigo-600">
                    <FolderKanban size={22} />
                </div>

                <div className="flex items-center gap-2">
                    {workspace.isDemo && (
                        <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-medium text-slate-600">
                            Demo
                        </span>
                    )}
                    <ArrowUpRight className="text-slate-400" size={20} />
                </div>
            </div>

            <h3 className="mt-4 font-semibold text-slate-900">
                {workspace.name}
            </h3>

            <p className="mt-1 text-sm text-slate-500">
                {workspace.description}
            </p>

            <div className="mt-5 flex items-center gap-2 text-xs text-slate-400">
                <Clock size={14} />
                {formatUpdatedAt(workspace.updatedAt)}
            </div>
        </button>
    )
}

export default WorkspaceCard


import {
    LayoutDashboard,
    FolderKanban,
    History,
    Monitor,
    Settings,
    RotateCcw,
} from 'lucide-react'

const navigation = [
    { name: 'Overview', icon: LayoutDashboard },
    { name: 'Workspaces', icon: FolderKanban },
    { name: 'Recovery Center', icon: History },
    { name: 'Device Activity', icon: Monitor },
    { name: 'Settings', icon: Settings },
]

function Sidebar() {
    return (
        <aside className="flex h-screen w-64 flex-col border-r border-slate-200 bg-white p-5">
            <div className="mb-10 flex items-center gap-3">
                <div className="rounded-xl bg-indigo-600 p-2 text-white">
                    <RotateCcw size={22} />
                </div>
                <h1 className="text-xl font-bold text-slate-900">
                    FlowBack
                </h1>
            </div>

            <p className="mb-3 text-xs font-semibold uppercase tracking-wider text-slate-400">
                Workspace
            </p>

            <nav className="flex flex-col gap-2">
                {navigation.map((item, index) => {
                    const Icon = item.icon

                    return (
                        <button
                            key={item.name}
                            className={`flex items-center gap-3 rounded-lg px-3 py-3 text-sm ${index === 0
                                    ? 'bg-indigo-50 font-semibold text-indigo-700'
                                    : 'text-slate-600 hover:bg-slate-50'
                                }`}
                        >
                            <Icon size={19} />
                            {item.name}
                        </button>
                    )
                })}
            </nav>
        </aside>
    )
}

export default Sidebar

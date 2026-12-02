
import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import {
    LayoutDashboard,
    FolderKanban,
    History,
    Monitor,
    RotateCcw,
} from 'lucide-react'

const navigation = [
    { name: 'Overview', icon: LayoutDashboard, sectionId: 'overview-section' },
    {
        name: 'Workspaces',
        icon: FolderKanban,
        sectionId: 'workspaces-section',
    },
    {
        name: 'Recovery Center',
        icon: History,
        sectionId: 'recovery-section',
    },
    {
        name: 'Device Activity',
        icon: Monitor,
        sectionId: 'recovery-section',
    },
]

function Sidebar() {
    const navigate = useNavigate()
    const [activeItem, setActiveItem] = useState('Overview')

    const handleSelect = (name: string, sectionId: string) => {
        setActiveItem(name)
        navigate('/')
        if (typeof document !== 'undefined') {
            const target = document.getElementById(sectionId)
            target?.scrollIntoView({ behavior: 'smooth', block: 'start' })
        }
    }

    return (
        <aside className="hidden h-screen w-64 shrink-0 flex-col border-r border-slate-200 bg-white p-5 md:flex">
            <div className="mb-10 flex items-center gap-3">
                <div className="rounded-xl bg-indigo-600 p-2 text-white">
                    <RotateCcw size={22} />
                </div>
                <h1 className="text-xl font-bold text-slate-900">FlowBack</h1>
            </div>

            <p className="mb-3 text-xs font-semibold uppercase tracking-wider text-slate-400">
                Workspace
            </p>

            <nav className="flex flex-col gap-2">
                {navigation.map((item) => {
                    const Icon = item.icon
                    const isActive = activeItem === item.name

                    return (
                        <button
                            key={item.name}
                            type="button"
                            onClick={() =>
                                handleSelect(item.name, item.sectionId)
                            }
                            className={`flex items-center gap-3 rounded-lg px-3 py-3 text-sm ${
                                isActive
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

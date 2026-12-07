import { useEffect } from 'react'
import { useNavigate } from 'react-router-dom'
import {
    LayoutDashboard,
    FolderKanban,
    History,
    Monitor,
    RotateCcw,
    X,
} from 'lucide-react'
import {
    useNavigationStore,
    type SidebarSectionName,
} from '../../store/navigationStore'

const navigation: Array<{
    name: SidebarSectionName
    icon: typeof LayoutDashboard
    sectionId: string
}> = [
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
        sectionId: 'activity-section',
    },
]

interface SidebarProps {
    mobileOpen?: boolean
    onMobileClose?: () => void
}

function Sidebar({ mobileOpen = false, onMobileClose }: SidebarProps) {
    const navigate = useNavigate()
    const activeItem = useNavigationStore(
        (state) => state.activeSidebarSection
    )
    const setActiveSidebarSection = useNavigationStore(
        (state) => state.setActiveSidebarSection
    )

    useEffect(() => {
        if (!mobileOpen || !onMobileClose) return
        const handleKeyDown = (event: KeyboardEvent) => {
            if (event.key === 'Escape') {
                event.preventDefault()
                onMobileClose()
            }
        }
        document.addEventListener('keydown', handleKeyDown)
        return () => document.removeEventListener('keydown', handleKeyDown)
    }, [mobileOpen, onMobileClose])

    const handleSelect = (name: SidebarSectionName, sectionId: string) => {
        setActiveSidebarSection(name)
        navigate('/')
        onMobileClose?.()
        if (typeof document !== 'undefined') {
            const target = document.getElementById(sectionId)
            target?.scrollIntoView?.({ behavior: 'smooth', block: 'start' })
        }
    }

    const renderNavContent = (isMobileDrawer: boolean) => (
        <>
            <div className="mb-8 flex items-center justify-between gap-3">
                <div className="flex items-center gap-3">
                    <div className="rounded-xl bg-indigo-600 p-2 text-white">
                        <RotateCcw size={22} />
                    </div>
                    <span className="text-xl font-bold text-slate-900">
                        FlowBack
                    </span>
                </div>
                {isMobileDrawer && onMobileClose && (
                    <button
                        type="button"
                        aria-label="Close navigation menu"
                        onClick={onMobileClose}
                        className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-900"
                    >
                        <X size={20} />
                    </button>
                )}
            </div>

            <p className="mb-3 text-xs font-semibold uppercase tracking-wider text-slate-500">
                Workspace
            </p>

            <nav aria-label="Primary navigation" className="flex flex-col gap-2">
                {navigation.map((item) => {
                    const Icon = item.icon
                    const isActive = activeItem === item.name

                    return (
                        <button
                            key={item.name}
                            type="button"
                            aria-current={isActive ? 'page' : undefined}
                            onClick={() =>
                                handleSelect(item.name, item.sectionId)
                            }
                            className={`flex items-center gap-3 rounded-lg px-3 py-3 text-left text-sm transition ${
                                isActive
                                    ? 'bg-indigo-50 font-semibold text-indigo-700'
                                    : 'text-slate-700 hover:bg-slate-50'
                            }`}
                        >
                            <Icon size={19} aria-hidden="true" />
                            <span>{item.name}</span>
                        </button>
                    )
                })}
            </nav>
        </>
    )

    return (
        <>
            <aside className="hidden h-screen w-64 shrink-0 flex-col border-r border-slate-200 bg-white p-5 md:sticky md:top-0 md:flex">
                {renderNavContent(false)}
            </aside>

            {mobileOpen && (
                <div
                    className="fixed inset-0 z-50 flex md:hidden"
                    role="dialog"
                    aria-modal="true"
                    aria-label="Mobile navigation"
                >
                    <div
                        className="fixed inset-0 bg-slate-950/40"
                        onClick={() => onMobileClose?.()}
                    />
                    <aside className="relative z-10 flex h-full w-72 max-w-[85vw] flex-col bg-white p-5 shadow-xl">
                        {renderNavContent(true)}
                    </aside>
                </div>
            )}
        </>
    )
}

export default Sidebar

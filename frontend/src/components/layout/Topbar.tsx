
import { useNavigate } from 'react-router-dom'
import { Bell, Search, LogOut } from 'lucide-react'
import { useAuthStore } from '../../store/authStore'

interface TopbarProps {
    searchQuery?: string
    onSearchChange?: (value: string) => void
}

function Topbar({ searchQuery = '', onSearchChange }: TopbarProps) {
    const navigate = useNavigate()
    const user = useAuthStore((state) => state.user)
    const isAuthenticated = useAuthStore((state) => state.isAuthenticated)
    const logout = useAuthStore((state) => state.logout)

    const displayName = user?.displayName ?? 'Analyst'
    const initial = displayName.trim().charAt(0).toUpperCase() || 'A'

    const handleLogout = async () => {
        await logout()
        navigate('/login', { replace: true })
    }

    return (
        <header className="flex h-20 items-center justify-between border-b border-slate-200 bg-white px-6 lg:px-8">
            <div>
                <h2 className="text-xl font-semibold text-slate-900">
                    Overview
                </h2>
                <p className="text-sm text-slate-500">
                    {user
                        ? `Welcome back, ${user.displayName}!`
                        : "Welcome back! Here's your workspace."}
                </p>
            </div>

            <div className="flex items-center gap-4">
                <div className="hidden items-center gap-2 rounded-lg border border-slate-200 px-3 py-2 sm:flex">
                    <Search size={17} className="text-slate-400" />
                    {onSearchChange ? (
                        <input
                            type="search"
                            aria-label="Search workspaces"
                            value={searchQuery}
                            onChange={(e) => onSearchChange(e.target.value)}
                            placeholder="Search workspaces..."
                            className="w-40 bg-transparent text-sm text-slate-700 outline-none placeholder:text-slate-400"
                        />
                    ) : (
                        <span className="text-sm text-slate-400">
                            Search...
                        </span>
                    )}
                </div>

                <button
                    type="button"
                    aria-label="Notifications"
                    className="relative text-slate-600 hover:text-slate-900"
                >
                    <Bell size={21} />
                    <span className="absolute -right-1 -top-1 h-2 w-2 rounded-full bg-red-500" />
                </button>

                <div className="flex items-center gap-2.5">
                    <div
                        title={user?.email ?? displayName}
                        className="flex h-9 w-9 items-center justify-center rounded-full bg-indigo-100 font-semibold text-indigo-700"
                    >
                        {initial}
                    </div>
                    <div className="hidden text-left md:block">
                        <p className="text-sm font-medium text-slate-700">
                            {displayName}
                        </p>
                        {user?.email && (
                            <p className="text-xs text-slate-400">
                                {user.email}
                            </p>
                        )}
                    </div>
                </div>

                {isAuthenticated && (
                    <button
                        type="button"
                        onClick={handleLogout}
                        aria-label="Sign out"
                        className="flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50 hover:text-slate-900"
                    >
                        <LogOut size={15} />
                        <span className="hidden sm:inline">Sign out</span>
                    </button>
                )}
            </div>
        </header>
    )
}

export default Topbar

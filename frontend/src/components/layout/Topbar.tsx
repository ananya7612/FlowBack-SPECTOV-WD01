import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import {
    AlertTriangle,
    Bell,
    CheckCircle2,
    CloudUpload,
    LogOut,
    Menu,
    Search,
    WifiOff,
    X,
} from 'lucide-react'
import { useAuthStore } from '../../store/authStore'
import { useSyncQueueStore } from '../../store/syncQueueStore'
import { useWorkspaceStore } from '../../store/workspaceStore'
import { useStorageStatusStore } from '../../store/storageStatusStore'

interface TopbarProps {
    searchQuery?: string
    onSearchChange?: (value: string) => void
    onOpenMobileMenu?: () => void
}

interface NotificationAlert {
    id: string
    severity: 'error' | 'warning' | 'info'
    title: string
    detail: string
    workspaceId?: string
}

function Topbar({
    searchQuery = '',
    onSearchChange,
    onOpenMobileMenu,
}: TopbarProps) {
    const navigate = useNavigate()
    const user = useAuthStore((state) => state.user)
    const isAuthenticated = useAuthStore((state) => state.isAuthenticated)
    const logout = useAuthStore((state) => state.logout)

    const conflictsByWorkspace = useSyncQueueStore(
        (state) => state.conflictsByWorkspace
    )
    const queueItems = useSyncQueueStore((state) => state.items)
    const isOnline = useSyncQueueStore((state) => state.isOnline)
    const lastSyncError = useSyncQueueStore((state) => state.lastSyncError)
    const workspaces = useWorkspaceStore((state) => state.workspaces)
    const remoteError = useWorkspaceStore((state) => state.remoteError)
    const storageByKey = useStorageStatusStore((state) => state.byKey)

    const [showNotifications, setShowNotifications] = useState(false)
    const notificationsRef = useRef<HTMLDivElement | null>(null)

    const displayName = user?.displayName ?? 'Analyst'
    const initial = displayName.trim().charAt(0).toUpperCase() || 'A'

    const workspaceNameById = new Map(
        workspaces.map((ws) => [ws.id, ws.name])
    )

    const alerts: NotificationAlert[] = []

    const storageErrors = Object.values(storageByKey)
        .map((entry) => entry?.error)
        .filter((err): err is string => Boolean(err))

    for (const err of storageErrors) {
        alerts.push({
            id: `storage-${err}`,
            severity: 'error',
            title: 'Local storage warning',
            detail: err,
        })
    }

    for (const [wsId, conflicts] of Object.entries(conflictsByWorkspace)) {
        if (conflicts && conflicts.length > 0) {
            alerts.push({
                id: `conflict-${wsId}`,
                severity: 'error',
                title: `Sync conflict in ${workspaceNameById.get(wsId) ?? 'Workspace'}`,
                detail: `${conflicts.length} open conflict${conflicts.length === 1 ? '' : 's'} require resolution.`,
                workspaceId: wsId,
            })
        }
    }

    if (isAuthenticated && (remoteError || lastSyncError)) {
        alerts.push({
            id: 'sync-error',
            severity: 'warning',
            title: 'Sync notice',
            detail: remoteError ?? lastSyncError ?? 'Server sync delayed.',
        })
    }

    if (isAuthenticated && queueItems.length > 0) {
        alerts.push({
            id: 'pending-queue',
            severity: 'warning',
            title: 'Pending offline sync',
            detail: `${queueItems.length} queued change${queueItems.length === 1 ? '' : 's'} will sync automatically when connected.`,
        })
    }

    if (isAuthenticated && !isOnline) {
        alerts.push({
            id: 'offline-mode',
            severity: 'info',
            title: 'Offline mode active',
            detail: 'Edits and snapshots are stored safely in IndexedDB.',
        })
    }

    useEffect(() => {
        if (!showNotifications) return
        const handleOutside = (event: MouseEvent) => {
            if (
                notificationsRef.current &&
                !notificationsRef.current.contains(event.target as Node)
            ) {
                setShowNotifications(false)
            }
        }
        const handleEscape = (event: KeyboardEvent) => {
            if (event.key === 'Escape') {
                setShowNotifications(false)
            }
        }
        document.addEventListener('mousedown', handleOutside)
        document.addEventListener('keydown', handleEscape)
        return () => {
            document.removeEventListener('mousedown', handleOutside)
            document.removeEventListener('keydown', handleEscape)
        }
    }, [showNotifications])

    const handleLogout = async () => {
        await logout()
        navigate('/login', { replace: true })
    }

    return (
        <header className="border-b border-slate-200 bg-white px-4 py-3 sm:px-6 lg:px-8">
            <div className="flex min-h-14 flex-wrap items-center justify-between gap-3">
                <div className="flex min-w-0 items-center gap-3">
                    {onOpenMobileMenu && (
                        <button
                            type="button"
                            aria-label="Open navigation menu"
                            onClick={onOpenMobileMenu}
                            className="rounded-lg border border-slate-200 p-2 text-slate-700 hover:bg-slate-50 md:hidden"
                        >
                            <Menu size={20} aria-hidden="true" />
                        </button>
                    )}

                    <div className="min-w-0">
                        <h2 className="truncate text-lg font-semibold text-slate-900 sm:text-xl">
                            Overview
                        </h2>
                        <p className="truncate text-xs text-slate-600 sm:text-sm">
                            {user
                                ? `Welcome back, ${user.displayName}!`
                                : "Welcome back! Here's your workspace."}
                        </p>
                    </div>
                </div>

                <div className="flex items-center gap-2.5 sm:gap-4">
                    {onSearchChange && (
                        <div className="hidden items-center gap-2 rounded-lg border border-slate-200 px-3 py-2 sm:flex">
                            <Search
                                size={17}
                                className="text-slate-500"
                                aria-hidden="true"
                            />
                            <input
                                type="search"
                                aria-label="Search workspaces"
                                value={searchQuery}
                                onChange={(e) => onSearchChange(e.target.value)}
                                placeholder="Search workspaces..."
                                className="w-40 bg-transparent text-sm text-slate-700 outline-none placeholder:text-slate-500 lg:w-52"
                            />
                        </div>
                    )}

                    <div className="relative" ref={notificationsRef}>
                        <button
                            type="button"
                            aria-label={
                                alerts.length > 0
                                    ? `Notifications (${alerts.length} active)`
                                    : 'Notifications'
                            }
                            aria-expanded={showNotifications}
                            aria-haspopup="true"
                            onClick={() =>
                                setShowNotifications((prev) => !prev)
                            }
                            className="relative rounded-lg p-2 text-slate-600 hover:bg-slate-100 hover:text-slate-900"
                        >
                            <Bell size={20} aria-hidden="true" />
                            {alerts.length > 0 && (
                                <span
                                    aria-hidden="true"
                                    className="absolute right-1.5 top-1.5 flex h-2.5 w-2.5 rounded-full bg-red-600 ring-2 ring-white"
                                />
                            )}
                        </button>

                        {showNotifications && (
                            <div
                                role="region"
                                aria-label="Notifications panel"
                                className="absolute right-0 z-40 mt-2 w-80 max-w-[calc(100vw-2rem)] rounded-xl border border-slate-200 bg-white p-4 shadow-lg"
                            >
                                <div className="mb-3 flex items-center justify-between">
                                    <h3 className="text-sm font-semibold text-slate-900">
                                        Sync &amp; Storage Alerts
                                    </h3>
                                    <button
                                        type="button"
                                        aria-label="Close notifications"
                                        onClick={() =>
                                            setShowNotifications(false)
                                        }
                                        className="rounded p-1 text-slate-500 hover:bg-slate-100 hover:text-slate-800"
                                    >
                                        <X size={15} />
                                    </button>
                                </div>

                                {alerts.length === 0 ? (
                                    <div className="flex items-center gap-2 rounded-lg bg-slate-50 px-3 py-2.5 text-xs text-slate-600">
                                        <CheckCircle2
                                            size={15}
                                            className="shrink-0 text-green-600"
                                        />
                                        <span>
                                            All caught up — no pending sync or
                                            storage alerts.
                                        </span>
                                    </div>
                                ) : (
                                    <div className="space-y-2.5">
                                        {alerts.map((alert) => {
                                            const Icon =
                                                alert.severity === 'error'
                                                    ? AlertTriangle
                                                    : alert.id ===
                                                        'offline-mode'
                                                      ? WifiOff
                                                      : CloudUpload
                                            return (
                                                <div
                                                    key={alert.id}
                                                    className={`rounded-lg border p-2.5 text-xs ${
                                                        alert.severity ===
                                                        'error'
                                                            ? 'border-red-200 bg-red-50 text-red-800'
                                                            : alert.severity ===
                                                                'warning'
                                                              ? 'border-amber-200 bg-amber-50 text-amber-800'
                                                              : 'border-slate-200 bg-slate-50 text-slate-700'
                                                    }`}
                                                >
                                                    <div className="flex items-start gap-2">
                                                        <Icon
                                                            size={14}
                                                            className="mt-0.5 shrink-0"
                                                        />
                                                        <div className="min-w-0 flex-1">
                                                            <p className="font-semibold">
                                                                {alert.title}
                                                            </p>
                                                            <p className="mt-0.5">
                                                                {alert.detail}
                                                            </p>
                                                            {alert.workspaceId && (
                                                                <button
                                                                    type="button"
                                                                    onClick={() => {
                                                                        setShowNotifications(
                                                                            false
                                                                        )
                                                                        navigate(
                                                                            `/workspace/${alert.workspaceId}`
                                                                        )
                                                                    }}
                                                                    className="mt-1.5 font-semibold underline"
                                                                >
                                                                    Open workspace
                                                                </button>
                                                            )}
                                                        </div>
                                                    </div>
                                                </div>
                                            )
                                        })}
                                    </div>
                                )}
                            </div>
                        )}
                    </div>

                    <div className="flex items-center gap-2.5">
                        <div
                            title={user?.email ?? displayName}
                            className="flex h-9 w-9 items-center justify-center rounded-full bg-indigo-100 font-semibold text-indigo-700"
                        >
                            {initial}
                        </div>
                        <div className="hidden text-left md:block">
                            <p className="text-sm font-medium text-slate-800">
                                {displayName}
                            </p>
                            {user?.email && (
                                <p className="text-xs text-slate-500">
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
                            className="flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 hover:text-slate-900"
                        >
                            <LogOut size={15} aria-hidden="true" />
                            <span className="hidden sm:inline">Sign out</span>
                        </button>
                    )}
                </div>
            </div>

            {onSearchChange && (
                <div className="mt-3 flex items-center gap-2 rounded-lg border border-slate-200 px-3 py-2 sm:hidden">
                    <Search
                        size={16}
                        className="text-slate-500"
                        aria-hidden="true"
                    />
                    <input
                        type="search"
                        aria-label="Search workspaces mobile"
                        value={searchQuery}
                        onChange={(e) => onSearchChange(e.target.value)}
                        placeholder="Search workspaces..."
                        className="w-full bg-transparent text-sm text-slate-700 outline-none placeholder:text-slate-500"
                    />
                </div>
            )}
        </header>
    )
}

export default Topbar

import { Navigate, Outlet, useLocation } from 'react-router-dom'
import { RotateCcw } from 'lucide-react'
import { useAuthStore } from '../../store/authStore'

export function ProtectedRoute() {
    const location = useLocation()
    const isAuthenticated = useAuthStore((state) => state.isAuthenticated)
    const isBootstrapping = useAuthStore((state) => state.isBootstrapping)

    if (isBootstrapping) {
        return (
            <div className="flex min-h-screen items-center justify-center bg-slate-50 p-6">
                <div className="flex items-center gap-3 rounded-xl border border-slate-200 bg-white px-6 py-4 text-sm text-slate-600 shadow-sm">
                    <RotateCcw
                        size={18}
                        className="animate-spin text-indigo-600"
                    />
                    <span>Verifying your FlowBack session...</span>
                </div>
            </div>
        )
    }

    if (!isAuthenticated) {
        return <Navigate to="/login" replace state={{ from: location }} />
    }

    return <Outlet />
}

export function PublicOnlyRoute() {
    const location = useLocation()
    const isAuthenticated = useAuthStore((state) => state.isAuthenticated)
    const isBootstrapping = useAuthStore((state) => state.isBootstrapping)

    if (isBootstrapping) {
        return (
            <div className="flex min-h-screen items-center justify-center bg-slate-50 p-6">
                <div className="flex items-center gap-3 rounded-xl border border-slate-200 bg-white px-6 py-4 text-sm text-slate-600 shadow-sm">
                    <RotateCcw
                        size={18}
                        className="animate-spin text-indigo-600"
                    />
                    <span>Checking session...</span>
                </div>
            </div>
        )
    }

    if (isAuthenticated) {
        const state = location.state as { from?: { pathname?: string } } | null
        const destination = state?.from?.pathname || '/'
        return <Navigate to={destination} replace />
    }

    return <Outlet />
}

import { useEffect, useRef } from 'react'
import { BrowserRouter, Routes, Route, useLocation } from 'react-router-dom'
import Dashboard from './pages/Dashboard'
import WorkspacePage from './pages/WorkspacePage'
import LoginPage from './pages/LoginPage'
import RegisterPage from './pages/RegisterPage'
import NotFound from './pages/NotFound'
import ErrorBoundary from './components/common/ErrorBoundary'
import {
    ProtectedRoute,
    PublicOnlyRoute,
} from './components/auth/ProtectedRoute'
import { useAuthStore } from './store/authStore'
import {
    NAVIGATION_STORAGE_KEY,
    useNavigationStore,
} from './store/navigationStore'
import {
    selectKeyStatus,
    useStorageStatusStore,
} from './store/storageStatusStore'
import {
    flushSyncQueue,
    startAutoSyncListeners,
} from './services/syncEngine'

function RoutePersistenceTracker() {
    const location = useLocation()
    const isAuthenticated = useAuthStore((state) => state.isAuthenticated)
    const isBootstrapping = useAuthStore((state) => state.isBootstrapping)
    const navigationStatus = useStorageStatusStore((state) =>
        selectKeyStatus(state, NAVIGATION_STORAGE_KEY)
    )
    const recordRouteVisit = useNavigationStore(
        (state) => state.recordRouteVisit
    )
    const prevPathnameRef = useRef<string | null>(null)

    useEffect(() => {
        if (!isAuthenticated) {
            prevPathnameRef.current = null
            return
        }
        if (isBootstrapping || !navigationStatus.hasHydrated) {
            return
        }

        const currentPath = location.pathname
        const prevPath = prevPathnameRef.current
        prevPathnameRef.current = currentPath

        // Preserve any stored /workspace/:id route on initial landing at '/' so the
        // non-intrusive Resume banner remains available without auto-redirecting.
        if (currentPath === '/' && prevPath === null) {
            return
        }

        if (currentPath === '/' || currentPath.startsWith('/workspace/')) {
            recordRouteVisit(currentPath)
        }
    }, [
        location.pathname,
        isAuthenticated,
        isBootstrapping,
        navigationStatus.hasHydrated,
        recordRouteVisit,
    ])

    return null
}

function App() {
    const bootstrapAuth = useAuthStore((state) => state.bootstrapAuth)
    const isAuthenticated = useAuthStore((state) => state.isAuthenticated)
    const isBootstrapping = useAuthStore((state) => state.isBootstrapping)

    useEffect(() => {
        void bootstrapAuth()
    }, [bootstrapAuth])

    useEffect(() => {
        if (!isAuthenticated || isBootstrapping) return
        const stopListeners = startAutoSyncListeners()
        void flushSyncQueue()
        return stopListeners
    }, [isAuthenticated, isBootstrapping])

    return (
        <ErrorBoundary>
            <BrowserRouter>
                <RoutePersistenceTracker />
                <Routes>
                    <Route element={<PublicOnlyRoute />}>
                        <Route path="/login" element={<LoginPage />} />
                        <Route path="/register" element={<RegisterPage />} />
                    </Route>

                    <Route element={<ProtectedRoute />}>
                        <Route path="/" element={<Dashboard />} />
                        <Route
                            path="/workspace/:id"
                            element={<WorkspacePage />}
                        />
                    </Route>

                    <Route path="*" element={<NotFound />} />
                </Routes>
            </BrowserRouter>
        </ErrorBoundary>
    )
}

export default App

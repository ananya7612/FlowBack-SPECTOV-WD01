import { useEffect } from 'react'
import { BrowserRouter, Routes, Route } from 'react-router-dom'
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
    flushSyncQueue,
    startAutoSyncListeners,
} from './services/syncEngine'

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

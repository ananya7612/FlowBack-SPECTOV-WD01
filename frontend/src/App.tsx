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

function App() {
    const bootstrapAuth = useAuthStore((state) => state.bootstrapAuth)

    useEffect(() => {
        void bootstrapAuth()
    }, [bootstrapAuth])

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

import { useEffect, useState } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import { AlertTriangle, Lock, Mail, Monitor, RotateCcw } from 'lucide-react'
import { useAuthStore } from '../store/authStore'

function LoginPage() {
    const navigate = useNavigate()
    const location = useLocation()
    const login = useAuthStore((state) => state.login)
    const isSubmitting = useAuthStore((state) => state.isSubmitting)
    const authError = useAuthStore((state) => state.authError)
    const validationErrors = useAuthStore((state) => state.validationErrors)
    const clearError = useAuthStore((state) => state.clearError)

    const [email, setEmail] = useState('')
    const [password, setPassword] = useState('')
    const [deviceLabel, setDeviceLabel] = useState('')
    const [localError, setLocalError] = useState<string | null>(null)

    useEffect(() => {
        clearError()
    }, [clearError])

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault()
        setLocalError(null)

        if (!email.trim()) {
            setLocalError('Email is required.')
            return
        }
        if (!password) {
            setLocalError('Password is required.')
            return
        }

        try {
            await login(email, password, deviceLabel)
            const state = location.state as {
                from?: { pathname?: string }
            } | null
            navigate(state?.from?.pathname || '/', { replace: true })
        } catch {
            // Error state is populated in authStore
        }
    }

    const displayError = localError ?? authError

    return (
        <main className="flex min-h-screen items-center justify-center bg-slate-50 px-4 py-12">
            <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-8 shadow-sm">
                <div className="mb-8 flex items-center gap-3">
                    <div className="rounded-xl bg-indigo-600 p-2.5 text-white">
                        <RotateCcw size={22} aria-hidden="true" />
                    </div>
                    <div>
                        <h1 className="text-xl font-bold text-slate-900">
                            FlowBack
                        </h1>
                        <p className="text-xs text-slate-600">
                            Never lose your place.
                        </p>
                    </div>
                </div>

                <h2 className="text-2xl font-bold text-slate-900">Sign in</h2>
                <p className="mt-1 text-sm text-slate-600">
                    Access your synced workspaces and recovery snapshots.
                </p>

                {displayError && (
                    <div
                        id="login-form-error"
                        role="alert"
                        className="mt-5 flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-red-700"
                    >
                        <AlertTriangle
                            size={16}
                            className="mt-0.5 shrink-0"
                            aria-hidden="true"
                        />
                        <span>{displayError}</span>
                    </div>
                )}

                <form onSubmit={handleSubmit} className="mt-6 space-y-4">
                    <div>
                        <label
                            htmlFor="login-email"
                            className="mb-1.5 block text-sm font-medium text-slate-700"
                        >
                            Email
                        </label>
                        <div className="relative">
                            <Mail
                                size={16}
                                aria-hidden="true"
                                className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-500"
                            />
                            <input
                                id="login-email"
                                type="email"
                                autoComplete="email"
                                required
                                value={email}
                                onChange={(e) => setEmail(e.target.value)}
                                placeholder="you@example.com"
                                aria-invalid={Boolean(
                                    validationErrors?.email || displayError
                                )}
                                aria-describedby={
                                    validationErrors?.email
                                        ? 'login-email-error'
                                        : displayError
                                          ? 'login-form-error'
                                          : undefined
                                }
                                className="w-full rounded-lg border border-slate-300 py-2.5 pl-9 pr-3 text-sm outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20"
                            />
                        </div>
                        {validationErrors?.email && (
                            <p
                                id="login-email-error"
                                role="alert"
                                className="mt-1 text-xs text-red-700"
                            >
                                {validationErrors.email}
                            </p>
                        )}
                    </div>

                    <div>
                        <label
                            htmlFor="login-password"
                            className="mb-1.5 block text-sm font-medium text-slate-700"
                        >
                            Password
                        </label>
                        <div className="relative">
                            <Lock
                                size={16}
                                aria-hidden="true"
                                className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-500"
                            />
                            <input
                                id="login-password"
                                type="password"
                                autoComplete="current-password"
                                required
                                value={password}
                                onChange={(e) => setPassword(e.target.value)}
                                placeholder="Enter your password"
                                aria-invalid={Boolean(
                                    validationErrors?.password || displayError
                                )}
                                aria-describedby={
                                    validationErrors?.password
                                        ? 'login-password-error'
                                        : displayError
                                          ? 'login-form-error'
                                          : undefined
                                }
                                className="w-full rounded-lg border border-slate-300 py-2.5 pl-9 pr-3 text-sm outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20"
                            />
                        </div>
                        {validationErrors?.password && (
                            <p
                                id="login-password-error"
                                role="alert"
                                className="mt-1 text-xs text-red-700"
                            >
                                {validationErrors.password}
                            </p>
                        )}
                    </div>

                    <div>
                        <label
                            htmlFor="login-device-label"
                            className="mb-1.5 block text-sm font-medium text-slate-700"
                        >
                            Device label{' '}
                            <span className="font-normal text-slate-500">
                                (optional)
                            </span>
                        </label>
                        <div className="relative">
                            <Monitor
                                size={16}
                                aria-hidden="true"
                                className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-500"
                            />
                            <input
                                id="login-device-label"
                                type="text"
                                maxLength={120}
                                value={deviceLabel}
                                onChange={(e) => setDeviceLabel(e.target.value)}
                                placeholder="e.g. Work Laptop"
                                className="w-full rounded-lg border border-slate-300 py-2.5 pl-9 pr-3 text-sm outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20"
                            />
                        </div>
                    </div>

                    <button
                        type="submit"
                        disabled={isSubmitting}
                        className="w-full rounded-lg bg-indigo-600 px-4 py-2.5 text-sm font-medium text-white transition hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-60"
                    >
                        {isSubmitting ? 'Signing in...' : 'Sign in'}
                    </button>
                </form>

                <p className="mt-6 text-center text-sm text-slate-600">
                    New to FlowBack?{' '}
                    <Link
                        to="/register"
                        className="font-medium text-indigo-700 hover:text-indigo-800"
                    >
                        Create an account
                    </Link>
                </p>
            </div>
        </main>
    )
}

export default LoginPage

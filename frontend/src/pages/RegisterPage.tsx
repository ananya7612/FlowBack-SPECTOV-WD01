import { useEffect, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { AlertTriangle, Lock, Mail, RotateCcw, User } from 'lucide-react'
import { useAuthStore } from '../store/authStore'

function RegisterPage() {
    const navigate = useNavigate()
    const register = useAuthStore((state) => state.register)
    const isSubmitting = useAuthStore((state) => state.isSubmitting)
    const authError = useAuthStore((state) => state.authError)
    const validationErrors = useAuthStore((state) => state.validationErrors)
    const clearError = useAuthStore((state) => state.clearError)

    const [displayName, setDisplayName] = useState('')
    const [email, setEmail] = useState('')
    const [password, setPassword] = useState('')
    const [localError, setLocalError] = useState<string | null>(null)

    useEffect(() => {
        clearError()
    }, [clearError])

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault()
        setLocalError(null)

        if (!displayName.trim()) {
            setLocalError('Display name is required.')
            return
        }
        if (!email.trim()) {
            setLocalError('Email is required.')
            return
        }
        if (password.length < 8) {
            setLocalError('Password must be at least 8 characters.')
            return
        }

        try {
            await register(email, password, displayName)
            navigate('/', { replace: true })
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

                <h2 className="text-2xl font-bold text-slate-900">
                    Create account
                </h2>
                <p className="mt-1 text-sm text-slate-600">
                    Start syncing workspaces and snapshots across devices.
                </p>

                {displayError && (
                    <div
                        id="register-form-error"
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
                            htmlFor="register-display-name"
                            className="mb-1.5 block text-sm font-medium text-slate-700"
                        >
                            Display name
                        </label>
                        <div className="relative">
                            <User
                                size={16}
                                aria-hidden="true"
                                className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-500"
                            />
                            <input
                                id="register-display-name"
                                type="text"
                                autoComplete="name"
                                required
                                maxLength={120}
                                value={displayName}
                                onChange={(e) => setDisplayName(e.target.value)}
                                placeholder="Alex Morgan"
                                aria-invalid={Boolean(
                                    validationErrors?.displayName ||
                                        displayError
                                )}
                                aria-describedby={
                                    validationErrors?.displayName
                                        ? 'register-display-name-error'
                                        : displayError
                                          ? 'register-form-error'
                                          : undefined
                                }
                                className="w-full rounded-lg border border-slate-300 py-2.5 pl-9 pr-3 text-sm outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20"
                            />
                        </div>
                        {validationErrors?.displayName && (
                            <p
                                id="register-display-name-error"
                                role="alert"
                                className="mt-1 text-xs text-red-700"
                            >
                                {validationErrors.displayName}
                            </p>
                        )}
                    </div>

                    <div>
                        <label
                            htmlFor="register-email"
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
                                id="register-email"
                                type="email"
                                autoComplete="email"
                                required
                                maxLength={255}
                                value={email}
                                onChange={(e) => setEmail(e.target.value)}
                                placeholder="you@example.com"
                                aria-invalid={Boolean(
                                    validationErrors?.email || displayError
                                )}
                                aria-describedby={
                                    validationErrors?.email
                                        ? 'register-email-error'
                                        : displayError
                                          ? 'register-form-error'
                                          : undefined
                                }
                                className="w-full rounded-lg border border-slate-300 py-2.5 pl-9 pr-3 text-sm outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20"
                            />
                        </div>
                        {validationErrors?.email && (
                            <p
                                id="register-email-error"
                                role="alert"
                                className="mt-1 text-xs text-red-700"
                            >
                                {validationErrors.email}
                            </p>
                        )}
                    </div>

                    <div>
                        <label
                            htmlFor="register-password"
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
                                id="register-password"
                                type="password"
                                autoComplete="new-password"
                                required
                                minLength={8}
                                maxLength={128}
                                value={password}
                                onChange={(e) => setPassword(e.target.value)}
                                placeholder="At least 8 characters"
                                aria-invalid={Boolean(
                                    validationErrors?.password || displayError
                                )}
                                aria-describedby={
                                    validationErrors?.password
                                        ? 'register-password-error'
                                        : displayError
                                          ? 'register-form-error'
                                          : undefined
                                }
                                className="w-full rounded-lg border border-slate-300 py-2.5 pl-9 pr-3 text-sm outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20"
                            />
                        </div>
                        {validationErrors?.password && (
                            <p
                                id="register-password-error"
                                role="alert"
                                className="mt-1 text-xs text-red-700"
                            >
                                {validationErrors.password}
                            </p>
                        )}
                    </div>

                    <button
                        type="submit"
                        disabled={isSubmitting}
                        className="w-full rounded-lg bg-indigo-600 px-4 py-2.5 text-sm font-medium text-white transition hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-60"
                    >
                        {isSubmitting
                            ? 'Creating account...'
                            : 'Create account'}
                    </button>
                </form>

                <p className="mt-6 text-center text-sm text-slate-600">
                    Already have an account?{' '}
                    <Link
                        to="/login"
                        className="font-medium text-indigo-700 hover:text-indigo-800"
                    >
                        Sign in
                    </Link>
                </p>
            </div>
        </main>
    )
}

export default RegisterPage

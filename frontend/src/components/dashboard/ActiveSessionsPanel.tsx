import { useCallback, useEffect, useRef, useState } from 'react'
import { Monitor, RefreshCw, ShieldAlert, Trash2 } from 'lucide-react'
import { authApi } from '../../api/auth'
import { ApiError } from '../../api/client'
import type { DeviceSessionResponse } from '../../api/types'
import { useAuthStore } from '../../store/authStore'

function formatSessionDate(value: string): string {
    const parsed = Date.parse(value)
    if (Number.isNaN(parsed)) return value
    return new Date(parsed).toLocaleString()
}

function ActiveSessionsPanel() {
    const isAuthenticated = useAuthStore((state) => state.isAuthenticated)
    const currentSessionId = useAuthStore((state) => state.sessionId)
    const authEpoch = useAuthStore((state) => state.authEpoch)

    const [sessions, setSessions] = useState<DeviceSessionResponse[]>([])
    const [isLoading, setIsLoading] = useState(false)
    const [error, setError] = useState<string | null>(null)
    const [notice, setNotice] = useState<string | null>(null)
    const [revokingById, setRevokingById] = useState<Record<string, boolean>>(
        {}
    )

    const mountedRef = useRef(true)
    const inFlightRevokeRef = useRef(new Set<string>())

    useEffect(() => {
        mountedRef.current = true
        return () => {
            mountedRef.current = false
        }
    }, [])

    const loadSessions = useCallback(async () => {
        if (!isAuthenticated) return
        const startedEpoch = useAuthStore.getState().authEpoch
        setIsLoading(true)
        setError(null)

        try {
            const list = await authApi.listSessions()
            if (
                !mountedRef.current ||
                useAuthStore.getState().authEpoch !== startedEpoch
            ) {
                return
            }
            setSessions(Array.isArray(list) ? list : [])
        } catch (err) {
            if (
                !mountedRef.current ||
                useAuthStore.getState().authEpoch !== startedEpoch
            ) {
                return
            }
            setError(
                err instanceof Error
                    ? err.message
                    : 'Unable to load active device sessions.'
            )
        } finally {
            if (
                mountedRef.current &&
                useAuthStore.getState().authEpoch === startedEpoch
            ) {
                setIsLoading(false)
            }
        }
    }, [isAuthenticated])

    useEffect(() => {
        if (!isAuthenticated) {
            return
        }
        let cancelled = false
        void Promise.resolve().then(() => {
            if (!cancelled) {
                void loadSessions()
            }
        })
        return () => {
            cancelled = true
        }
    }, [isAuthenticated, authEpoch, loadSessions])

    const handleRevoke = async (targetSession: DeviceSessionResponse) => {
        const isCurrent =
            targetSession.currentSession ||
            targetSession.id === currentSessionId
        if (isCurrent || inFlightRevokeRef.current.has(targetSession.id)) {
            return
        }

        const startedEpoch = useAuthStore.getState().authEpoch
        inFlightRevokeRef.current.add(targetSession.id)
        setRevokingById((prev) => ({ ...prev, [targetSession.id]: true }))
        setError(null)
        setNotice(null)

        try {
            await authApi.revokeSession(targetSession.id)
            if (
                !mountedRef.current ||
                useAuthStore.getState().authEpoch !== startedEpoch
            ) {
                return
            }
            setSessions((prev) =>
                prev.filter((item) => item.id !== targetSession.id)
            )
            setNotice(
                `Revoked access for ${targetSession.deviceLabel || 'device session'}.`
            )
        } catch (err) {
            if (
                !mountedRef.current ||
                useAuthStore.getState().authEpoch !== startedEpoch
            ) {
                return
            }
            if (err instanceof ApiError && err.status === 404) {
                setSessions((prev) =>
                    prev.filter((item) => item.id !== targetSession.id)
                )
                setNotice('Device session was already revoked.')
                return
            }
            setError(
                err instanceof Error
                    ? err.message
                    : 'Failed to revoke device session.'
            )
        } finally {
            inFlightRevokeRef.current.delete(targetSession.id)
            if (mountedRef.current) {
                setRevokingById((prev) => {
                    const next = { ...prev }
                    delete next[targetSession.id]
                    return next
                })
            }
        }
    }

    if (!isAuthenticated) {
        return null
    }

    return (
        <section
            aria-label="Active device sessions"
            className="rounded-xl border border-slate-200 bg-white p-5"
        >
            <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                <div>
                    <h3 className="font-semibold text-slate-900">
                        Active Devices &amp; Sessions
                    </h3>
                    <p className="text-xs text-slate-600">
                        Signed-in browsers authorized for this account.
                    </p>
                </div>

                <button
                    type="button"
                    disabled={isLoading}
                    onClick={() => void loadSessions()}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                >
                    <RefreshCw
                        size={13}
                        className={isLoading ? 'animate-spin' : ''}
                        aria-hidden="true"
                    />
                    Refresh
                </button>
            </div>

            {notice && (
                <p
                    role="status"
                    className="mb-3 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-800"
                >
                    {notice}
                </p>
            )}

            {error && (
                <div
                    role="alert"
                    className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700"
                >
                    <span className="flex items-center gap-1.5">
                        <ShieldAlert size={14} aria-hidden="true" />
                        {error}
                    </span>
                    <button
                        type="button"
                        onClick={() => void loadSessions()}
                        className="rounded border border-red-300 bg-white px-2.5 py-1 font-medium text-red-700 hover:bg-red-100"
                    >
                        Retry
                    </button>
                </div>
            )}

            {isLoading && sessions.length === 0 ? (
                <p className="text-sm text-slate-500">
                    Loading active device sessions...
                </p>
            ) : !error && sessions.length === 0 ? (
                <p className="text-sm text-slate-500">
                    No active device sessions found.
                </p>
            ) : (
                <div className="space-y-3">
                    {sessions.map((session) => {
                        const isCurrent =
                            session.currentSession ||
                            session.id === currentSessionId
                        const isRevoking = Boolean(revokingById[session.id])

                        return (
                            <div
                                key={session.id}
                                className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-200 p-3"
                            >
                                <div className="flex min-w-0 items-start gap-3">
                                    <div className="rounded-lg bg-indigo-50 p-2 text-indigo-600">
                                        <Monitor
                                            size={16}
                                            aria-hidden="true"
                                        />
                                    </div>
                                    <div className="min-w-0">
                                        <div className="flex flex-wrap items-center gap-2">
                                            <p className="truncate text-sm font-medium text-slate-900">
                                                {session.deviceLabel ||
                                                    'FlowBack Web Session'}
                                            </p>
                                            {isCurrent && (
                                                <span className="rounded-full bg-indigo-50 px-2 py-0.5 text-[11px] font-semibold text-indigo-700">
                                                    Current device
                                                </span>
                                            )}
                                        </div>
                                        <p className="text-xs text-slate-500">
                                            Last active{' '}
                                            {formatSessionDate(
                                                session.lastSeenAt
                                            )}
                                            {' · '}
                                            Expires{' '}
                                            {formatSessionDate(
                                                session.expiresAt
                                            )}
                                        </p>
                                    </div>
                                </div>

                                {isCurrent ? (
                                    <span className="text-xs font-medium text-slate-500">
                                        Use Logout to sign out
                                    </span>
                                ) : (
                                    <button
                                        type="button"
                                        disabled={isRevoking}
                                        onClick={() =>
                                            void handleRevoke(session)
                                        }
                                        className="inline-flex items-center gap-1 rounded-lg border border-red-200 px-2.5 py-1.5 text-xs font-medium text-red-700 hover:bg-red-50 disabled:opacity-50"
                                    >
                                        <Trash2
                                            size={13}
                                            aria-hidden="true"
                                        />
                                        {isRevoking
                                            ? 'Revoking...'
                                            : 'Revoke Session'}
                                    </button>
                                )}
                            </div>
                        )
                    })}
                </div>
            )}
        </section>
    )
}

export default ActiveSessionsPanel

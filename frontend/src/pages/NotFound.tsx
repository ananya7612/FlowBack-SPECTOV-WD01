import { useNavigate } from 'react-router-dom'
import { ArrowLeft } from 'lucide-react'

function NotFound() {
    const navigate = useNavigate()

    return (
        <main className="flex min-h-screen items-center justify-center bg-slate-50 p-6">
            <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-8 text-center shadow-sm">
                <p className="text-sm font-semibold text-indigo-600">404</p>
                <h1 className="mt-2 text-2xl font-bold text-slate-900">
                    Page not found
                </h1>
                <p className="mt-2 text-sm text-slate-500">
                    The page you requested does not exist in FlowBack.
                </p>
                <button
                    type="button"
                    onClick={() => navigate('/')}
                    className="mt-6 inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-700"
                >
                    <ArrowLeft size={16} />
                    Back to Dashboard
                </button>
            </div>
        </main>
    )
}

export default NotFound

import { Component, type ErrorInfo, type ReactNode } from 'react'

interface ErrorBoundaryProps {
    children: ReactNode
}

interface ErrorBoundaryState {
    hasError: boolean
    errorMessage: string | null
}

class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
    constructor(props: ErrorBoundaryProps) {
        super(props)
        this.state = {
            hasError: false,
            errorMessage: null,
        }
    }

    static getDerivedStateFromError(error: Error): ErrorBoundaryState {
        return {
            hasError: true,
            errorMessage: error.message || 'An unexpected error occurred.',
        }
    }

    componentDidCatch(error: Error, info: ErrorInfo): void {
        console.error('Uncaught application error:', error, info)
    }

    render() {
        if (this.state.hasError) {
            return (
                <div className="flex min-h-screen items-center justify-center bg-slate-50 p-6">
                    <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
                        <h1 className="text-xl font-bold text-slate-900">
                            Something went wrong
                        </h1>
                        <p className="mt-2 text-sm text-slate-600">
                            FlowBack encountered an unexpected rendering error.
                            Your locally saved data in IndexedDB has not been
                            deleted.
                        </p>
                        {this.state.errorMessage && (
                            <p className="mt-3 rounded-lg bg-red-50 px-3 py-2 text-xs text-red-700">
                                {this.state.errorMessage}
                            </p>
                        )}
                        <div className="mt-5 flex gap-3">
                            <button
                                type="button"
                                onClick={() => window.location.assign('/')}
                                className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-700"
                            >
                                Back to Dashboard
                            </button>
                            <button
                                type="button"
                                onClick={() => window.location.reload()}
                                className="rounded-lg border border-slate-300 px-4 py-2 text-sm text-slate-700 hover:bg-slate-50"
                            >
                                Reload Page
                            </button>
                        </div>
                    </div>
                </div>
            )
        }

        return this.props.children
    }
}

export default ErrorBoundary

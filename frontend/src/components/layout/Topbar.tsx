
import { Bell, Search, ChevronDown } from 'lucide-react'

function Topbar() {
    return (
        <header className="flex h-20 items-center justify-between border-b border-slate-200 bg-white px-8">
            <div>
                <h2 className="text-xl font-semibold text-slate-900">
                    Overview
                </h2>
                <p className="text-sm text-slate-500">
                    Welcome back! Here's your workspace.
                </p>
            </div>

            <div className="flex items-center gap-5">
                <div className="flex items-center gap-2 rounded-lg border border-slate-200 px-3 py-2">
                    <Search size={17} className="text-slate-400" />
                    <span className="text-sm text-slate-400">
                        Search...
                    </span>
                </div>

                <button className="relative text-slate-600">
                    <Bell size={21} />
                    <span className="absolute -right-1 -top-1 h-2 w-2 rounded-full bg-red-500" />
                </button>

                <div className="flex items-center gap-2">
                    <div className="flex h-9 w-9 items-center justify-center rounded-full bg-indigo-100 font-semibold text-indigo-700">
                        A
                    </div>
                    <span className="text-sm font-medium text-slate-700">
                        Analyst
                    </span>
                    <ChevronDown size={16} />
                </div>
            </div>
        </header>
    )
}

export default Topbar

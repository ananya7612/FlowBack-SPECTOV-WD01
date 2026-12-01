import {
    Cloud,
    CloudUpload,
    CheckCircle2,
    AlertCircle,
    HardDrive,
} from 'lucide-react'

type Status = 'synced' | 'syncing' | 'pending' | 'error' | 'local'

interface SyncStatusProps {
    status: Status
}

const config = {
    local: {
        label: 'Local persistence active (cloud sync not connected)',
        icon: HardDrive,
        color: 'text-slate-700 bg-slate-100',
    },
    synced: {
        label: 'All changes synced',
        icon: CheckCircle2,
        color: 'text-green-600 bg-green-50',
    },
    syncing: {
        label: 'Synchronizing...',
        icon: Cloud,
        color: 'text-blue-600 bg-blue-50',
    },
    pending: {
        label: 'Changes pending',
        icon: CloudUpload,
        color: 'text-amber-600 bg-amber-50',
    },
    error: {
        label: 'Local storage error',
        icon: AlertCircle,
        color: 'text-red-600 bg-red-50',
    },
}

function SyncStatus({ status }: SyncStatusProps) {
    const item = config[status]
    const Icon = item.icon

    return (
        <div
            className={`inline-flex items-center gap-2 rounded-full px-3 py-2 text-sm ${item.color}`}
        >
            <Icon size={16} />
            {item.label}
        </div>
    )
}

export default SyncStatus

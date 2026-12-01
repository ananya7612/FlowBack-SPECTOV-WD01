import 'fake-indexeddb/auto'
import '@testing-library/jest-dom/vitest'
import { cleanup } from '@testing-library/react'
import { afterEach, vi } from 'vitest'

// Provide ResizeObserver stub for Recharts ResponsiveContainer in jsdom
class ResizeObserverStub {
    observe() {}
    unobserve() {}
    disconnect() {}
}

if (typeof globalThis.ResizeObserver === 'undefined') {
    globalThis.ResizeObserver = ResizeObserverStub
}

if (typeof window !== 'undefined') {
    window.scrollTo = vi.fn()
}

afterEach(() => {
    cleanup()
})

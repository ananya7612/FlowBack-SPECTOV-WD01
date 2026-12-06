import { useEffect, useRef, type ReactNode } from 'react'

interface ModalDialogProps {
    isOpen: boolean
    onClose: () => void
    titleId: string
    maxWidthClass?: string
    disableClose?: boolean
    children: ReactNode
}

const FOCUSABLE_SELECTOR = [
    'a[href]',
    'button:not([disabled])',
    'input:not([disabled]):not([type="hidden"])',
    'select:not([disabled])',
    'textarea:not([disabled])',
    '[tabindex]:not([tabindex="-1"])',
].join(', ')

export function ModalDialog({
    isOpen,
    onClose,
    titleId,
    maxWidthClass = 'max-w-md',
    disableClose = false,
    children,
}: ModalDialogProps) {
    const dialogRef = useRef<HTMLDivElement | null>(null)
    const previousFocusRef = useRef<HTMLElement | null>(null)
    const onCloseRef = useRef(onClose)

    useEffect(() => {
        onCloseRef.current = onClose
    }, [onClose])

    useEffect(() => {
        if (!isOpen) return

        previousFocusRef.current =
            document.activeElement instanceof HTMLElement
                ? document.activeElement
                : null

        const dialogNode = dialogRef.current
        if (dialogNode) {
            const focusable = Array.from(
                dialogNode.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)
            )
            const firstInput =
                focusable.find(
                    (el) =>
                        el.tagName === 'INPUT' ||
                        el.tagName === 'TEXTAREA' ||
                        el.tagName === 'SELECT'
                ) ?? focusable[0]

            if (firstInput) {
                firstInput.focus()
            } else {
                dialogNode.focus()
            }
        }

        const handleKeyDown = (event: KeyboardEvent) => {
            if (event.key === 'Escape') {
                if (!disableClose) {
                    event.preventDefault()
                    onCloseRef.current()
                }
                return
            }

            if (event.key === 'Tab' && dialogRef.current) {
                const focusables = Array.from(
                    dialogRef.current.querySelectorAll<HTMLElement>(
                        FOCUSABLE_SELECTOR
                    )
                )
                if (focusables.length === 0) return

                const first = focusables[0]!
                const last = focusables[focusables.length - 1]!

                if (event.shiftKey) {
                    if (
                        document.activeElement === first ||
                        !dialogRef.current.contains(document.activeElement)
                    ) {
                        event.preventDefault()
                        last.focus()
                    }
                } else if (
                    document.activeElement === last ||
                    !dialogRef.current.contains(document.activeElement)
                ) {
                    event.preventDefault()
                    first.focus()
                }
            }
        }

        document.addEventListener('keydown', handleKeyDown)

        return () => {
            document.removeEventListener('keydown', handleKeyDown)
            if (
                previousFocusRef.current &&
                document.contains(previousFocusRef.current)
            ) {
                previousFocusRef.current.focus()
            }
        }
    }, [isOpen, disableClose])

    if (!isOpen) return null

    return (
        <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/40 p-4"
            onMouseDown={(event) => {
                if (
                    !disableClose &&
                    event.target === event.currentTarget
                ) {
                    onClose()
                }
            }}
        >
            <div
                ref={dialogRef}
                role="dialog"
                aria-modal="true"
                aria-labelledby={titleId}
                tabIndex={-1}
                className={`max-h-[90vh] w-full overflow-y-auto rounded-2xl bg-white p-6 shadow-xl outline-none ${maxWidthClass}`}
            >
                {children}
            </div>
        </div>
    )
}

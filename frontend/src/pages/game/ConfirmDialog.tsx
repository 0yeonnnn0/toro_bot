// 되돌릴 수 없는 행동(기권, 게임 끝내기) 전에 띄우는 확인 창. 브라우저 기본 <dialog>를 쓴다.
import { useEffect, useId, useRef } from 'react'

interface ConfirmDialogProps {
  open: boolean
  title: string
  message: string
  confirmLabel: string
  onConfirm: () => void
  onCancel: () => void
}

export default function ConfirmDialog({ open, title, message, confirmLabel, onConfirm, onCancel }: ConfirmDialogProps) {
  const ref = useRef<HTMLDialogElement>(null)
  const titleId = useId()

  useEffect(() => {
    const dialog = ref.current
    if (!dialog) return
    if (open && !dialog.open) dialog.showModal()
    if (!open && dialog.open) dialog.close()
  }, [open])

  return (
    <dialog
      ref={ref}
      className="lt-dialog"
      aria-labelledby={titleId}
      onCancel={event => {
        // Esc 로 닫을 때도 화면 상태를 맞춘다
        event.preventDefault()
        onCancel()
      }}
    >
      <p id={titleId} className="lt-dialog-title">
        {title}
      </p>
      <p className="lt-dialog-message">{message}</p>
      <div className="lt-dialog-actions">
        <button type="button" className="lt-btn is-ghost" onClick={onCancel}>
          취소
        </button>
        <button type="button" className="lt-btn is-danger" onClick={onConfirm}>
          {confirmLabel}
        </button>
      </div>
    </dialog>
  )
}

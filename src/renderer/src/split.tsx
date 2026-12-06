// Lines between windows stacked on top of each other: drag them up or down.
// The sizes are kept on this computer for the next start.

import { useEffect, useState, type PointerEvent as ReactPointerEvent } from 'react'

const KEY = 'opergent.splits'

function loadAll(): Record<string, unknown> {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(KEY) ?? '{}')
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), Math.max(min, max))
}

/** A size that stays for the next start: a share between 0 and 1, or a height in pixels. */
export function useStoredSize(name: string, fallback: number, min: number, max: number): [number, (value: number) => void] {
  const [value, setValue] = useState(() => {
    const stored = loadAll()[name]
    return typeof stored === 'number' && Number.isFinite(stored) ? clamp(stored, min, max) : fallback
  })
  useEffect(() => {
    try {
      localStorage.setItem(KEY, JSON.stringify({ ...loadAll(), [name]: value }))
    } catch {
      // Not kept; the next start uses the default.
    }
  }, [name, value])
  return [value, setValue]
}

/** Follows the pointer while a line is dragged; onMove gets the pointer's height in the window. */
function dragLine(event: ReactPointerEvent<HTMLDivElement>, onMove: (clientY: number) => void): void {
  if (event.button !== 0) return
  event.preventDefault()
  const target = event.currentTarget
  target.setPointerCapture(event.pointerId)
  target.classList.add('active')
  const move = (e: PointerEvent) => onMove(e.clientY)
  const up = () => {
    target.classList.remove('active')
    target.removeEventListener('pointermove', move)
    target.removeEventListener('pointerup', up)
    target.removeEventListener('pointercancel', up)
  }
  target.addEventListener('pointermove', move)
  target.addEventListener('pointerup', up)
  target.addEventListener('pointercancel', up)
}

/**
 * The line between an upper and a lower window. Dragging it sets the lower
 * window's share of the height both have together.
 */
export function SplitLine({
  label,
  testId,
  upper,
  lower,
  minUpper = 60,
  minLower = 120,
  onShare
}: {
  label: string
  testId: string
  upper: () => HTMLElement | null
  lower: () => HTMLElement | null
  minUpper?: number
  minLower?: number
  onShare(share: number): void
}) {
  return (
    <div
      className="split-line"
      role="separator"
      aria-orientation="horizontal"
      aria-label={label}
      title="Drag to change the height"
      data-testid={testId}
      onPointerDown={(event) => {
        const a = upper()
        const b = lower()
        if (!a || !b) return
        const bottom = b.getBoundingClientRect().bottom
        const total = a.offsetHeight + b.offsetHeight
        if (total <= 0) return
        dragLine(event, (y) => onShare(clamp(bottom - y, minLower, total - minUpper) / total))
      }}
    />
  )
}

/** The line above a window whose height is set in pixels, e.g. the message box. */
export function HeightLine({
  label,
  testId,
  height,
  min,
  max,
  onHeight
}: {
  label: string
  testId: string
  height: number
  min: number
  max: () => number
  onHeight(height: number): void
}) {
  return (
    <div
      className="split-line"
      role="separator"
      aria-orientation="horizontal"
      aria-label={label}
      title="Drag to change the height"
      data-testid={testId}
      onPointerDown={(event) => {
        const startY = event.clientY
        const start = height
        const limit = max()
        dragLine(event, (y) => onHeight(Math.round(clamp(start + (startY - y), min, limit))))
      }}
    />
  )
}

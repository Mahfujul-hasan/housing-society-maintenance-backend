import { randomUUID } from 'node:crypto'

import { nextSequence } from './db.js'

export const newId = () => randomUUID()

/** Human-readable, per-year sequential reference such as CMP-2026-00042. */
export function nextReference(prefix, date = new Date()) {
  const year = date.getUTCFullYear()
  const sequence = nextSequence(`${prefix}-${year}`)
  return `${prefix}-${year}-${String(sequence).padStart(5, '0')}`
}

import { can } from '../auth/context.js'
import { findById } from './db.js'

export function pick(record, keys) {
  if (!record) return null
  return Object.fromEntries(keys.filter((key) => key in record).map((key) => [key, record[key]]))
}

/** Compact embedded reference, e.g. `{ id, code, name, nameBn }`. */
export function summary(collection, id, keys = ['id', 'code', 'name', 'nameBn']) {
  return id ? pick(findById(collection, id), keys) : null
}

export function canSeeContact(viewer, target) {
  return Boolean(viewer) && (viewer.id === target.id || can(viewer, 'user.contact.view'))
}

/** Public user card. Phone/email only for the user themselves or contact-authorised roles. */
export function userSummary(id, viewer) {
  const user = id ? findById('users', id) : null
  if (!user) return null
  const card = { id: user.id, name: user.name, role: user.role, avatarUrl: user.avatarUrl ?? null }
  if (canSeeContact(viewer, user)) {
    card.phone = user.phone ?? null
    card.email = user.email ?? null
  }
  return card
}

export function presentWith(def, record, viewer, options = {}) {
  if (!record) return record
  const output = { ...record }
  for (const key of def.hidden ?? []) delete output[key]
  return def.present ? def.present(output, viewer, options) : output
}

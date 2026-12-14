import { insert } from './db.js'
import { newId } from './refs.js'
import { nowIso } from './time.js'

export const systemActor = (societyId) => ({ id: null, role: 'system', name: 'System', societyId })

/** Append-only audit record. Never update or delete rows in `audit-logs`. */
export function audit(actor, action, entityType, entityId, { changes = null, reason = null, metadata = null } = {}) {
  insert('audit-logs', {
    id: newId(),
    societyId: actor.societyId ?? null,
    action,
    entityType,
    entityId,
    actorId: actor.id ?? null,
    actorRole: actor.role ?? 'system',
    actorName: actor.name ?? 'System',
    changes,
    reason,
    metadata,
    ip: actor.ip ?? null,
    createdAt: nowIso(),
  })
}

export function diff(before, after, keys = Object.keys(after)) {
  const changes = {}
  for (const key of keys) {
    if (JSON.stringify(before[key]) !== JSON.stringify(after[key])) {
      changes[key] = { from: before[key] ?? null, to: after[key] ?? null }
    }
  }
  return Object.keys(changes).length ? changes : null
}

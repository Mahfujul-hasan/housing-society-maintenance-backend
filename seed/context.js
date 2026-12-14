import { DEFAULT_UTC_OFFSET_MINUTES, MINUTE_MS, localDate } from '../src/core/time.js'

export const COLLECTIONS = [
  'societies',
  'roles',
  'users',
  'blocks',
  'locations',
  'properties',
  'memberships',
  'assets',
  'departments',
  'skills',
  'teams',
  'shifts',
  'staff-profiles',
  'complaint-categories',
  'sla-rules',
  'complaints',
  'complaint-events',
  'complaint-comments',
  'work-orders',
  'work-order-updates',
  'maintenance-plans',
  'rosters',
  'roster-assignments',
  'roster-versions',
  'attendance',
  'leave-requests',
  'announcements',
  'announcement-acks',
  'notifications',
  'staff-messages',
  'incidents',
  'patrol-checklists',
  'patrol-rounds',
  'emergency-contacts',
  'audit-logs',
  'uploads',
  'idempotency-keys',
  'revoked-tokens',
  'password-resets',
]

/** Deterministic PRNG (mulberry32) so every reseed produces the same ids and data. */
export function createRng(seed) {
  let state = seed >>> 0
  const next = () => {
    state = (state + 0x6d2b79f5) | 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  const rng = {
    next,
    int: (min, max) => Math.floor(next() * (max - min + 1)) + min,
    pick: (items) => items[Math.floor(next() * items.length)],
    chance: (probability) => next() < probability,
    weighted: (entries) => {
      const total = entries.reduce((sum, [, weight]) => sum + weight, 0)
      let roll = next() * total
      for (const [value, weight] of entries) {
        roll -= weight
        if (roll <= 0) return value
      }
      return entries.at(-1)[0]
    },
    shuffle: (items) => {
      const copy = [...items]
      for (let index = copy.length - 1; index > 0; index -= 1) {
        const swap = Math.floor(next() * (index + 1))
        ;[copy[index], copy[swap]] = [copy[swap], copy[index]]
      }
      return copy
    },
    uuid: () => {
      const hex = Array.from({ length: 32 }, () => Math.floor(next() * 16).toString(16)).join('')
      const variant = '89ab'[Math.floor(next() * 4)]
      return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`
    },
  }
  return rng
}

export function createContext() {
  const rng = createRng(20261209)
  const now = Date.now()
  const db = Object.fromEntries(COLLECTIONS.map((name) => [name, []]))
  db.counters = {}

  const ctx = {
    rng,
    now,
    db,
    offset: DEFAULT_UTC_OFFSET_MINUTES,
    today: localDate(new Date(now).toISOString()),
    ref: {},
    id: () => rng.uuid(),
    iso: (ms) => new Date(ms).toISOString(),
    minutesAgo: (minutes) => new Date(now - minutes * MINUTE_MS).toISOString(),
    clamp: (ms) => Math.min(ms, now - MINUTE_MS),
    add(collection, record) {
      db[collection].push(record)
      return record
    },
    notify(userId, type, { params = {}, entityType = null, entityId = null, at, priority = 'normal' }) {
      if (!userId) return
      const createdMs = Date.parse(at)
      const old = now - createdMs > 2 * 24 * 60 * MINUTE_MS
      db.notifications.push({
        id: rng.uuid(),
        societyId: ctx.ref.societyId,
        userId,
        type,
        params,
        entityType,
        entityId,
        priority,
        channel: 'in_app',
        deliveryStatus: 'delivered',
        readAt: old || rng.chance(0.35) ? new Date(Math.min(createdMs + rng.int(5, 600) * MINUTE_MS, now)).toISOString() : null,
        createdAt: at,
      })
    },
    audit(actor, action, entityType, entityId, at, extra = {}) {
      db['audit-logs'].push({
        id: rng.uuid(),
        societyId: ctx.ref.societyId,
        action,
        entityType,
        entityId,
        actorId: actor?.id ?? null,
        actorRole: actor?.role ?? 'system',
        actorName: actor?.name ?? 'System',
        changes: extra.changes ?? null,
        reason: extra.reason ?? null,
        metadata: extra.metadata ?? null,
        ip: actor ? '127.0.0.1' : null,
        createdAt: at,
      })
    },
  }
  return ctx
}

/** Reference numbers are assigned once, in creation order, so they read chronologically. */
export function assignReferences(ctx, collection, prefix) {
  const rows = [...ctx.db[collection]].sort((a, b) => a.createdAt.localeCompare(b.createdAt))
  for (const row of rows) {
    const year = new Date(row.createdAt).getUTCFullYear()
    const key = `${prefix}-${year}`
    ctx.db.counters[key] = (ctx.db.counters[key] ?? 0) + 1
    row.referenceNo = `${prefix}-${year}-${String(ctx.db.counters[key]).padStart(5, '0')}`
  }
}

const BN_DIGITS = '০১২৩৪৫৬৭৮৯'
export const toBnDigits = (value) => String(value).replace(/\d/g, (digit) => BN_DIGITS[Number(digit)])

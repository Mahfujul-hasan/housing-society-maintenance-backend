import { findOne, insert, save } from './db.js'
import { nowIso } from './time.js'

/**
 * Honors an `Idempotency-Key` request header: a retried request with the same
 * key replays the first successful response instead of creating duplicates.
 */
export function idempotent(handler) {
  return (req, res, next) => {
    const key = req.get('idempotency-key')
    if (!key) return handler(req, res, next)

    const scopeKey = `${req.user.id}:${req.method}:${req.originalUrl}:${key}`
    const replay = findOne('idempotency-keys', (row) => row.scopeKey === scopeKey)
    if (replay) {
      res.set('Idempotent-Replay', 'true')
      return res.status(replay.status).json(replay.body)
    }

    const json = res.json.bind(res)
    res.json = (body) => {
      if (res.statusCode < 400) {
        insert('idempotency-keys', { scopeKey, status: res.statusCode, body, createdAt: nowIso() })
        save()
      }
      return json(body)
    }
    return handler(req, res, next)
  }
}

import { insert, table } from './db.js'
import { newId } from './refs.js'
import { nowIso } from './time.js'

const DEDUPE_WINDOW_MS = 2 * 60_000

/**
 * In-app notification. Stores a language-neutral `type` + `params`; the
 * frontend renders the text from its i18n catalogue (`notifications.<type>`)
 * and builds the link from `entityType` + `entityId`.
 */
export function notify(
  recipientIds,
  { societyId, type, params = {}, entityType = null, entityId = null, priority = 'normal', actorId = null },
) {
  const recipients = [...new Set(recipientIds.filter(Boolean))].filter((id) => id !== actorId)
  const cutoff = Date.now() - DEDUPE_WINDOW_MS

  for (const userId of recipients) {
    const duplicate = table('notifications').some(
      (row) =>
        row.userId === userId &&
        row.type === type &&
        row.entityId === entityId &&
        !row.readAt &&
        Date.parse(row.createdAt) > cutoff,
    )
    if (duplicate) continue

    insert('notifications', {
      id: newId(),
      societyId,
      userId,
      type,
      params,
      entityType,
      entityId,
      priority,
      channel: 'in_app',
      deliveryStatus: 'delivered',
      readAt: null,
      createdAt: nowIso(),
    })
  }
}

import { createRouter, getVisible, registerCrud, visibleRows } from '../core/crud.js'
import { save } from '../core/db.js'
import { handle, sendData } from '../core/http.js'
import { nowIso } from '../core/time.js'

export const notificationDef = {
  name: 'notifications',
  entity: 'notification',
  label: 'Notification',
  permissions: { read: '*' },
  scope: (user) => (row) => row.userId === user.id,
  filters: ['type', 'priority', 'entityType'],
  customFilters: { unread: (row, value) => !row.readAt === (value === 'true') },
}

export const router = createRouter()

router.get(
  '/unread-count',
  handle((req, res) => {
    const unread = visibleRows(notificationDef, req.user).filter((row) => !row.readAt)
    sendData(res, { count: unread.length, critical: unread.filter((row) => row.priority === 'critical').length })
  }),
)

router.post(
  '/read-all',
  handle((req, res) => {
    const stamp = nowIso()
    const unread = visibleRows(notificationDef, req.user).filter((row) => !row.readAt)
    for (const row of unread) row.readAt = stamp
    save()
    sendData(res, { updated: unread.length })
  }),
)

router.post(
  '/:id/read',
  handle((req, res) => {
    const notification = getVisible(notificationDef, req.params.id, req.user)
    notification.readAt ??= nowIso()
    save()
    sendData(res, notification)
  }),
)

registerCrud(router, notificationDef)

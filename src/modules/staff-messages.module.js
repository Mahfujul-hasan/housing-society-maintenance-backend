import { can } from '../auth/context.js'
import { authorize } from '../auth/middleware.js'
import { ATTACHMENT_IDS_RULE, resolveAttachments } from '../core/attachments.js'
import { createRouter, getVisible, registerCrud } from '../core/crud.js'
import { save } from '../core/db.js'
import { conflict, handle, sendData } from '../core/http.js'
import { notify } from '../core/notify.js'
import { summary, userSummary } from '../core/present.js'
import { nowIso } from '../core/time.js'
import { validate } from '../core/validate.js'
import { adminIds, supervisorOfStaff } from '../domain/recipients.js'

/** Work-related messages from staff to supervisors: blockers, material requests, emergencies. */
export const staffMessageDef = {
  name: 'staff-messages',
  entity: 'staff_message',
  label: 'Message',
  permissions: { read: ['staff-message.view.all', 'staff-message.send'], create: 'staff-message.send' },
  scope: (user) => (can(user, 'staff-message.view.all') ? null : (row) => row.fromId === user.id),
  filters: ['type', 'status', 'priority', 'workOrderId', 'fromId'],
  search: ['body'],
  schema: {
    type: { type: 'enum', required: true, values: ['blocker', 'material_request', 'emergency', 'general'] },
    body: { type: 'text', required: true, min: 2, max: 2000 },
    priority: { type: 'enum', values: ['normal', 'important', 'critical'], default: 'normal' },
    workOrderId: { type: 'id', ref: 'work-orders' },
    attachmentIds: ATTACHMENT_IDS_RULE,
  },
  beforeCreate: (record, req) => {
    const { attachmentIds, ...rest } = record
    return {
      ...rest,
      priority: rest.type === 'emergency' ? 'critical' : rest.priority,
      attachments: resolveAttachments(attachmentIds, req.user),
      fromId: req.user.id,
      status: 'open',
      handledBy: null,
      handledAt: null,
      resolutionNote: null,
    }
  },
  afterCreate: (record, req) => {
    const recipients = [supervisorOfStaff(req.user.id), ...(record.type === 'emergency' ? adminIds(record.societyId) : [])]
    notify(recipients, {
      societyId: record.societyId,
      type: 'staff_message.received',
      params: { type: record.type, from: req.user.name },
      entityType: 'staff_message',
      entityId: record.id,
      priority: record.priority,
      actorId: req.user.id,
    })
  },
  present: (message, viewer) => ({
    ...message,
    from: userSummary(message.fromId, viewer),
    handledByUser: userSummary(message.handledBy, viewer),
    workOrder: summary('work-orders', message.workOrderId, ['id', 'referenceNo', 'title', 'status']),
  }),
}

export const router = createRouter()

for (const [action, from, to] of [
  ['acknowledge', ['open'], 'acknowledged'],
  ['resolve', ['open', 'acknowledged'], 'resolved'],
]) {
  router.post(
    `/:id/${action}`,
    authorize('staff-message.view.all'),
    handle((req, res) => {
      const message = getVisible(staffMessageDef, req.params.id, req.user)
      if (!from.includes(message.status)) throw conflict(`Message is already ${message.status}`)
      const { note } = validate(req.body, { note: { type: 'string', max: 500 } })
      Object.assign(message, { status: to, handledBy: req.user.id, handledAt: nowIso(), updatedAt: nowIso(), ...(to === 'resolved' ? { resolutionNote: note ?? null } : {}) })
      notify([message.fromId], { societyId: message.societyId, type: `staff_message.${to}`, params: {}, entityType: 'staff_message', entityId: message.id, actorId: req.user.id })
      save()
      sendData(res, staffMessageDef.present({ ...message }, req.user))
    }),
  )
}

registerCrud(router, staffMessageDef)

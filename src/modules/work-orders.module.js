import { can } from '../auth/context.js'
import { authorize } from '../auth/middleware.js'
import { audit } from '../core/audit.js'
import { ATTACHMENT_IDS_RULE, resolveAttachments } from '../core/attachments.js'
import { createRouter, getVisible, registerCrud } from '../core/crud.js'
import { filter, findById, save } from '../core/db.js'
import { conflict, fieldError, forbidden, handle, notFound, sendData, unprocessable } from '../core/http.js'
import { idempotent } from '../core/idempotency.js'
import { notify } from '../core/notify.js'
import { summary, userSummary } from '../core/present.js'
import { localDate, nowIso } from '../core/time.js'
import { validate } from '../core/validate.js'
import { assertTransition } from '../core/workflow.js'
import { PRIORITIES } from '../domain/complaint-machine.js'
import { advanceDue } from '../domain/maintenance.js'
import { adminIds } from '../domain/recipients.js'
import { societyOffset } from '../domain/society.js'
import {
  CHECKLIST_ITEM_RULE,
  MATERIAL_RULE,
  PAUSE_REASONS,
  WORK_ORDER_MACHINE,
  WORK_ORDER_OPEN,
  WORK_ORDER_SOURCES,
  addWorkOrderUpdate,
  buildChecklist,
  createWorkOrder,
  isWorkOrderOverdue,
  syncComplaintFromWorkOrder,
  validateAssignee,
} from '../domain/work-orders.js'

const READ = ['work-order.view.all', 'work-order.view.scoped', 'work-order.view.assigned']

export function workOrderActions(workOrder, user) {
  const status = workOrder.status
  const isAssignee = workOrder.assigneeId === user.id && can(user, 'work-order.execute')
  const actions = []
  const when = (condition, action) => condition && actions.push(action)
  const open = WORK_ORDER_OPEN.includes(status)

  when(can(user, 'work-order.assign') && ['unassigned', 'assigned', 'accepted'].includes(status), 'assign')
  when(isAssignee && status === 'assigned', 'accept')
  when(isAssignee && status === 'assigned', 'decline')
  when(isAssignee && status === 'accepted', 'start')
  when(isAssignee && status === 'in_progress', 'pause')
  when(isAssignee && status === 'paused', 'resume')
  when(isAssignee && status === 'in_progress', 'update_checklist')
  when(isAssignee && status === 'in_progress', 'submit')
  when(isAssignee && ['in_progress', 'paused'].includes(status), 'request_follow_up')
  when(open && (isAssignee || can(user, 'work-order.assign')), 'add_update')
  when(can(user, 'work-order.verify') && status === 'submitted', 'verify')
  when(can(user, 'work-order.cancel') && open, 'cancel')
  when(can(user, 'work-order.create') && open, 'edit')
  return actions
}

export const workOrderDef = {
  name: 'work-orders',
  entity: 'work_order',
  label: 'Work order',
  permissions: { read: READ },
  scope: (user) => {
    if (can(user, 'work-order.view.all')) return null
    const scoped = can(user, 'work-order.view.scoped')
    const assigned = can(user, 'work-order.view.assigned')
    return (row) =>
      (assigned && row.assigneeId === user.id) ||
      (scoped && (user.zoneIds.includes(row.blockId) || row.supervisorId === user.id || row.createdBy === user.id || row.assigneeId === user.id))
  },
  filters: [
    'status',
    'priority',
    'source',
    'assigneeId',
    'teamId',
    'supervisorId',
    'blockId',
    'locationId',
    'assetId',
    'complaintId',
    'maintenancePlanId',
    'incidentId',
  ],
  customFilters: {
    overdue: (row, value) => isWorkOrderOverdue(row) === (value === 'true'),
    dueOn: (row, value) => Boolean(row.dueAt) && localDate(row.dueAt, societyOffset(row.societyId)) === value,
    mine: (row, value, { user }) => value !== 'true' || row.assigneeId === user.id,
    /** Inclusive due-date range in society local dates (YYYY-MM-DD). */
    dueFrom: (row, value) => Boolean(row.dueAt) && localDate(row.dueAt, societyOffset(row.societyId)) >= value,
    dueTo: (row, value) => Boolean(row.dueAt) && localDate(row.dueAt, societyOffset(row.societyId)) <= value,
  },
  search: ['referenceNo', 'title', 'scope'],
  dateField: 'createdAt',
  present: (workOrder, viewer) => {
    const complaint = findById('complaints', workOrder.complaintId)
    return {
      ...workOrder,
      location: summary('locations', workOrder.locationId, ['id', 'code', 'name', 'nameBn', 'type']),
      block: summary('blocks', workOrder.blockId),
      asset: summary('assets', workOrder.assetId),
      assignee: userSummary(workOrder.assigneeId, viewer),
      supervisor: userSummary(workOrder.supervisorId, viewer),
      team: summary('teams', workOrder.teamId),
      requiredSkill: summary('skills', workOrder.requiredSkillId),
      complaint: complaint ? { id: complaint.id, referenceNo: complaint.referenceNo, title: complaint.title, status: complaint.status } : null,
      maintenancePlan: summary('maintenance-plans', workOrder.maintenancePlanId, ['id', 'code', 'name', 'nameBn']),
      checklistProgress: {
        done: workOrder.checklist.filter((item) => item.done).length,
        total: workOrder.checklist.length,
      },
      isOverdue: isWorkOrderOverdue(workOrder),
      allowedActions: workOrderActions(workOrder, viewer),
    }
  },
}

const present = (workOrder, user) => workOrderDef.present({ ...workOrder }, user)
const load = (req) => getVisible(workOrderDef, req.params.id, req.user)

function requireAssignee(workOrder, user) {
  if (workOrder.assigneeId !== user.id || !can(user, 'work-order.execute')) {
    throw forbidden('Only the assigned staff member can do this')
  }
}

function move(workOrder, to, user, { type, note = null, metadata = null, extra = {} }) {
  assertTransition(WORK_ORDER_MACHINE, workOrder.status, to, 'work order')
  Object.assign(workOrder, extra, { status: to, updatedAt: nowIso(), updatedBy: user.id })
  addWorkOrderUpdate(workOrder, user.id, { type, note, metadata })
}

function notifyWorkOrder(workOrder, recipients, type, user, priority = 'normal', params = {}) {
  notify(recipients, {
    societyId: workOrder.societyId,
    type,
    params: { referenceNo: workOrder.referenceNo, title: workOrder.title, ...params },
    entityType: 'work_order',
    entityId: workOrder.id,
    priority,
    actorId: user.id,
  })
}

/** Statuses whose plan can still be rewritten: nobody has started the work yet. */
const PLANNING_OPEN = ['unassigned', 'assigned', 'accepted']

/**
 * Hands the job to somebody, from the assign action or from an edit that names a new
 * assignee. Both carry the same rules, so they run the same code: the skill check, the
 * status move, the two notifications and the audit entry.
 */
function assignWorkOrder(workOrder, user, { assigneeId, teamId, dueAt, reason = null, overrideReason = null }) {
  validateAssignee(user.societyId, assigneeId, workOrder.requiredSkillId, overrideReason)
  const previous = workOrder.assigneeId
  if (previous && previous !== assigneeId && !reason) throw fieldError('reason', 'is required when reassigning')

  move(workOrder, 'assigned', user, {
    type: 'assigned',
    note: reason,
    metadata: { from: previous, to: assigneeId },
    extra: {
      assigneeId,
      teamId: teamId ?? workOrder.teamId,
      dueAt: dueAt ?? workOrder.dueAt,
      assignedAt: nowIso(),
      acceptedAt: null,
    },
  })
  if (previous && previous !== assigneeId) notifyWorkOrder(workOrder, [previous], 'work_order.reassigned_away', user)
  notifyWorkOrder(workOrder, [assigneeId], 'work_order.assigned', user, workOrder.priority === 'emergency' ? 'critical' : 'important')
  audit(user, previous ? 'work_order.reassigned' : 'work_order.assigned', 'work_order', workOrder.id, {
    changes: { assigneeId: { from: previous, to: assigneeId } },
    reason: overrideReason ?? reason ?? null,
  })
  return previous
}

const CREATE_SCHEMA = {
  title: { type: 'string', required: true, min: 3, max: 150 },
  scope: { type: 'text', required: true, min: 5, max: 3000 },
  source: { type: 'enum', values: WORK_ORDER_SOURCES, default: 'direct' },
  locationId: { type: 'id', ref: 'locations' },
  blockId: { type: 'id', ref: 'blocks' },
  assetId: { type: 'id', ref: 'assets' },
  priority: { type: 'enum', values: PRIORITIES, default: 'medium' },
  requiredSkillId: { type: 'id', ref: 'skills' },
  assigneeId: { type: 'id', ref: 'users' },
  teamId: { type: 'id', ref: 'teams' },
  supervisorId: { type: 'id', ref: 'users' },
  overrideReason: { type: 'string', max: 500 },
  dueAt: 'datetime',
  checklist: { type: 'array', of: CHECKLIST_ITEM_RULE, max: 30 },
  materials: { type: 'array', of: MATERIAL_RULE, max: 30 },
  safetyNotes: { type: 'text', max: 1000 },
  attachmentIds: ATTACHMENT_IDS_RULE,
}

export const router = createRouter()

router.post(
  '/',
  authorize('work-order.create'),
  idempotent(
    handle((req, res) => {
      const { attachmentIds, ...input } = validate(req.body, CREATE_SCHEMA)
      if (!input.locationId && !input.blockId && !input.assetId) {
        throw fieldError('locationId', 'select a location, block or asset')
      }
      const blockId = input.blockId ?? findById('locations', input.locationId)?.blockId ?? findById('assets', input.assetId)?.blockId
      if (!can(req.user, 'work-order.view.all') && blockId && !req.user.zoneIds.includes(blockId)) {
        throw forbidden('You can only create work orders inside your assigned zones')
      }
      const workOrder = createWorkOrder({ ...input, attachments: resolveAttachments(attachmentIds, req.user) }, req.user)
      save()
      sendData(res, present(workOrder, req.user), 201)
    }),
  ),
)

router.patch(
  '/:id',
  authorize('work-order.create'),
  handle((req, res) => {
    const workOrder = load(req)
    if (!WORK_ORDER_OPEN.includes(workOrder.status)) throw conflict('Only open work orders can be edited')
    const changes = validate(
      req.body,
      {
        title: { type: 'string', min: 3, max: 150 },
        scope: { type: 'text', min: 5, max: 3000 },
        source: { type: 'enum', values: WORK_ORDER_SOURCES },
        locationId: { type: 'id', ref: 'locations' },
        blockId: { type: 'id', ref: 'blocks' },
        assetId: { type: 'id', ref: 'assets' },
        priority: { type: 'enum', values: PRIORITIES },
        requiredSkillId: { type: 'id', ref: 'skills' },
        assigneeId: { type: 'id', ref: 'users' },
        overrideReason: { type: 'string', max: 500 },
        assigneeChangeReason: { type: 'string', max: 500 },
        dueAt: 'datetime',
        dueChangeReason: { type: 'string', max: 500 },
        checklist: { type: 'array', of: CHECKLIST_ITEM_RULE, max: 30 },
        materials: { type: 'array', of: MATERIAL_RULE, max: 30 },
        safetyNotes: { type: 'text', max: 1000 },
        attachmentIds: ATTACHMENT_IDS_RULE,
      },
      { partial: true },
    )
    const { dueChangeReason, assigneeChangeReason, overrideReason, assigneeId, attachmentIds, checklist, ...rest } = changes

    // Where the job is may still move while it is only planned: the zone rule is the one
    // the create endpoint applies, because the edited job has to pass what a new one would.
    const movingPlace = ['locationId', 'blockId', 'assetId'].some((key) => rest[key] !== undefined)
    if (movingPlace) {
      if (!PLANNING_OPEN.includes(workOrder.status)) throw conflict('The place cannot be changed after work has started')
      const locationId = rest.locationId ?? null
      const blockId = rest.blockId ?? null
      const assetId = rest.assetId ?? null
      if (!locationId && !blockId && !assetId) throw fieldError('locationId', 'select a location, block or asset')
      const asset = assetId ? findById('assets', assetId) : null
      const resolvedBlockId = blockId ?? findById('locations', locationId)?.blockId ?? asset?.blockId ?? null
      if (!can(req.user, 'work-order.view.all') && resolvedBlockId && !req.user.zoneIds.includes(resolvedBlockId)) {
        throw forbidden('You can only move work orders inside your assigned zones')
      }
      rest.locationId = locationId ?? asset?.locationId ?? null
      rest.blockId = resolvedBlockId
      rest.assetId = assetId
      const from = { locationId: workOrder.locationId, blockId: workOrder.blockId, assetId: workOrder.assetId }
      const to = { locationId: rest.locationId, blockId: rest.blockId, assetId: rest.assetId }
      if (JSON.stringify(from) !== JSON.stringify(to)) {
        addWorkOrderUpdate(workOrder, req.user.id, { type: 'place_changed', metadata: { from, to } })
        audit(req.user, 'work_order.place_changed', 'work_order', workOrder.id, { changes: { place: { from, to } } })
      }
    }

    if (attachmentIds) rest.attachments = resolveAttachments(attachmentIds, req.user)

    if (rest.dueAt && rest.dueAt !== workOrder.dueAt) {
      if (!dueChangeReason) throw fieldError('dueChangeReason', 'is required when changing the due date')
      addWorkOrderUpdate(workOrder, req.user.id, { type: 'due_changed', note: dueChangeReason, metadata: { from: workOrder.dueAt, to: rest.dueAt } })
      audit(req.user, 'work_order.due_changed', 'work_order', workOrder.id, { changes: { dueAt: { from: workOrder.dueAt, to: rest.dueAt } }, reason: dueChangeReason })
      rest.overdueNotifiedAt = null
      rest.dueSoonNotifiedAt = null
    }
    if (checklist) {
      if (!PLANNING_OPEN.includes(workOrder.status)) {
        throw conflict('Checklist cannot be replaced after work has started')
      }
      rest.checklist = buildChecklist(checklist)
    }
    Object.assign(workOrder, rest, { updatedAt: nowIso(), updatedBy: req.user.id })

    // A new assignee is an assignment, not a field: it moves the status and tells both
    // people, so the edit hands it to the same code the assign action runs.
    if (assigneeId !== undefined && assigneeId !== workOrder.assigneeId) {
      if (!can(req.user, 'work-order.assign')) throw forbidden('You cannot assign work orders')
      if (!PLANNING_OPEN.includes(workOrder.status)) throw conflict('The assignee cannot be changed after work has started')
      assignWorkOrder(workOrder, req.user, {
        assigneeId,
        reason: assigneeChangeReason ?? null,
        overrideReason: overrideReason ?? null,
      })
    }

    save()
    sendData(res, present(workOrder, req.user))
  }),
)

router.post(
  '/:id/assign',
  authorize('work-order.assign'),
  handle((req, res) => {
    const workOrder = load(req)
    const input = validate(req.body, {
      assigneeId: { type: 'id', required: true, ref: 'users' },
      teamId: { type: 'id', ref: 'teams' },
      dueAt: 'datetime',
      reason: { type: 'string', max: 500 },
      overrideReason: { type: 'string', max: 500 },
    })
    assignWorkOrder(workOrder, req.user, {
      assigneeId: input.assigneeId,
      teamId: input.teamId,
      dueAt: input.dueAt,
      reason: input.reason ?? null,
      overrideReason: input.overrideReason ?? null,
    })
    save()
    sendData(res, present(workOrder, req.user))
  }),
)

router.post(
  '/:id/accept',
  authorize('work-order.execute'),
  handle((req, res) => {
    const workOrder = load(req)
    requireAssignee(workOrder, req.user)
    move(workOrder, 'accepted', req.user, { type: 'accepted', extra: { acceptedAt: nowIso() } })
    save()
    sendData(res, present(workOrder, req.user))
  }),
)

router.post(
  '/:id/decline',
  authorize('work-order.execute'),
  handle((req, res) => {
    const workOrder = load(req)
    requireAssignee(workOrder, req.user)
    const { reason } = validate(req.body, { reason: { type: 'text', required: true, min: 3, max: 1000 } })
    move(workOrder, 'unassigned', req.user, { type: 'declined', note: reason, extra: { assigneeId: null, assignedAt: null } })
    notifyWorkOrder(workOrder, [workOrder.supervisorId], 'work_order.declined', req.user, 'important', { reason })
    save()
    sendData(res, present(workOrder, req.user))
  }),
)

router.post(
  '/:id/start',
  authorize('work-order.execute'),
  handle((req, res) => {
    const workOrder = load(req)
    requireAssignee(workOrder, req.user)
    move(workOrder, 'in_progress', req.user, { type: 'started', extra: { startedAt: workOrder.startedAt ?? nowIso() } })
    syncComplaintFromWorkOrder(workOrder, 'started', req.user)
    save()
    sendData(res, present(workOrder, req.user))
  }),
)

router.post(
  '/:id/pause',
  authorize('work-order.execute'),
  handle((req, res) => {
    const workOrder = load(req)
    requireAssignee(workOrder, req.user)
    const input = validate(req.body, {
      reason: { type: 'enum', required: true, values: PAUSE_REASONS },
      note: { type: 'text', max: 1000 },
    })
    if (input.reason === 'other' && !input.note) throw fieldError('note', 'is required when the reason is "other"')
    move(workOrder, 'paused', req.user, {
      type: 'paused',
      note: input.note ?? null,
      metadata: { reason: input.reason },
      extra: { pause: { reason: input.reason, note: input.note ?? null, at: nowIso() } },
    })
    notifyWorkOrder(workOrder, [workOrder.supervisorId], 'work_order.paused', req.user, 'important', { reason: input.reason })
    save()
    sendData(res, present(workOrder, req.user))
  }),
)

router.post(
  '/:id/resume',
  authorize('work-order.execute'),
  handle((req, res) => {
    const workOrder = load(req)
    requireAssignee(workOrder, req.user)
    move(workOrder, 'in_progress', req.user, { type: 'resumed', extra: { pause: null } })
    save()
    sendData(res, present(workOrder, req.user))
  }),
)

router.get(
  '/:id/updates',
  authorize(READ),
  handle((req, res) => {
    const workOrder = load(req)
    const updates = filter('work-order-updates', (row) => row.workOrderId === workOrder.id)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      .map((row) => ({ ...row, actor: userSummary(row.actorId, req.user) }))
    sendData(res, updates)
  }),
)

router.post(
  '/:id/updates',
  authorize('work-order.execute', 'work-order.assign'),
  handle((req, res) => {
    const workOrder = load(req)
    const isAssignee = workOrder.assigneeId === req.user.id
    if (!isAssignee && !can(req.user, 'work-order.assign')) throw forbidden()
    if (!WORK_ORDER_OPEN.includes(workOrder.status)) throw conflict('Updates can only be added to open work orders')
    const input = validate(req.body, {
      type: { type: 'enum', values: ['progress', 'blocker', 'help_request', 'material_request'], default: 'progress' },
      note: { type: 'text', required: true, min: 2, max: 2000 },
      attachmentIds: ATTACHMENT_IDS_RULE,
    })
    addWorkOrderUpdate(workOrder, req.user.id, {
      type: input.type,
      note: input.note,
      attachments: resolveAttachments(input.attachmentIds, req.user),
    })
    if (input.type !== 'progress' && isAssignee) {
      notifyWorkOrder(workOrder, [workOrder.supervisorId], `work_order.${input.type}`, req.user, 'important')
    } else if (!isAssignee) {
      notifyWorkOrder(workOrder, [workOrder.assigneeId], 'work_order.update_added', req.user)
    }
    workOrder.updatedAt = nowIso()
    save()
    sendData(res, present(workOrder, req.user), 201)
  }),
)

router.patch(
  '/:id/checklist/:itemId',
  authorize('work-order.execute'),
  handle((req, res) => {
    const workOrder = load(req)
    requireAssignee(workOrder, req.user)
    if (workOrder.status !== 'in_progress') throw conflict('Start the work order before updating the checklist')
    const item = workOrder.checklist.find((entry) => entry.id === req.params.itemId)
    if (!item) throw notFound('Checklist item not found')
    const input = validate(req.body, { done: 'boolean', note: { type: 'text', max: 1000 }, reading: { type: 'string', max: 50 } }, { partial: true })
    Object.assign(item, input)
    if (input.done !== undefined) Object.assign(item, { doneAt: input.done ? nowIso() : null, doneBy: input.done ? req.user.id : null })
    workOrder.updatedAt = nowIso()
    save()
    sendData(res, present(workOrder, req.user))
  }),
)

router.post(
  '/:id/submit',
  authorize('work-order.execute'),
  handle((req, res) => {
    const workOrder = load(req)
    requireAssignee(workOrder, req.user)
    const input = validate(req.body, {
      summary: { type: 'text', required: true, min: 5, max: 3000 },
      timeSpentMinutes: { type: 'integer', min: 0, max: 10_000 },
      followUpNeeded: { type: 'boolean', default: false },
      followUpNote: { type: 'text', max: 1000 },
      attachmentIds: ATTACHMENT_IDS_RULE,
    })
    const pending = workOrder.checklist.filter((item) => item.required && !item.done)
    if (pending.length) {
      throw unprocessable('Complete all required checklist items first', pending.map((item) => ({ field: `checklist.${item.id}`, message: item.label })))
    }
    const stamp = nowIso()
    const { attachmentIds, ...completion } = input
    move(workOrder, 'submitted', req.user, {
      type: 'submitted',
      note: input.summary,
      extra: {
        submittedAt: stamp,
        completion: { ...completion, attachments: resolveAttachments(attachmentIds, req.user), submittedAt: stamp },
      },
    })
    syncComplaintFromWorkOrder(workOrder, 'submitted', req.user)
    notifyWorkOrder(workOrder, [workOrder.supervisorId], 'work_order.submitted', req.user, 'important')
    save()
    sendData(res, present(workOrder, req.user))
  }),
)

router.post(
  '/:id/verify',
  authorize('work-order.verify'),
  handle((req, res) => {
    const workOrder = load(req)
    const input = validate(req.body, {
      result: { type: 'enum', required: true, values: ['approved', 'returned'] },
      comment: { type: 'text', max: 2000 },
      newDueAt: 'datetime',
    })
    const stamp = nowIso()
    const verification = { result: input.result, comment: input.comment ?? null, verifiedBy: req.user.id, verifiedAt: stamp }

    if (input.result === 'approved') {
      move(workOrder, 'closed', req.user, {
        type: 'verified',
        note: input.comment ?? null,
        extra: { verification, closedAt: stamp, verificationHistory: [...workOrder.verificationHistory, verification] },
      })
      const plan = findById('maintenance-plans', workOrder.maintenancePlanId)
      if (plan) Object.assign(plan, { lastCompletedAt: stamp, updatedAt: stamp })
      const asset = findById('assets', workOrder.assetId)
      if (asset && workOrder.source === 'preventive') {
        Object.assign(asset, {
          lastServiceAt: stamp,
          nextServiceAt: plan ? plan.nextDueAt : advanceDue(stamp, 'month', 1),
          updatedAt: stamp,
        })
      }
      syncComplaintFromWorkOrder(workOrder, 'closed', req.user)
      notifyWorkOrder(workOrder, [workOrder.assigneeId], 'work_order.verified', req.user)
    } else {
      if (!input.comment) throw fieldError('comment', 'is required when returning work')
      if (!input.newDueAt) throw fieldError('newDueAt', 'is required when returning work')
      move(workOrder, 'in_progress', req.user, {
        type: 'returned',
        note: input.comment,
        extra: {
          verification,
          verificationHistory: [...workOrder.verificationHistory, verification],
          returnCount: workOrder.returnCount + 1,
          dueAt: input.newDueAt,
          overdueNotifiedAt: null,
          dueSoonNotifiedAt: null,
        },
      })
      syncComplaintFromWorkOrder(workOrder, 'returned', req.user)
      notifyWorkOrder(workOrder, [workOrder.assigneeId], 'work_order.returned', req.user, 'important', { comment: input.comment })
    }
    audit(req.user, `work_order.${input.result === 'approved' ? 'verified' : 'returned'}`, 'work_order', workOrder.id, { reason: input.comment ?? null })
    save()
    sendData(res, present(workOrder, req.user))
  }),
)

router.post(
  '/:id/cancel',
  authorize('work-order.cancel'),
  handle((req, res) => {
    const workOrder = load(req)
    const { reason } = validate(req.body, { reason: { type: 'text', required: true, min: 3, max: 1000 } })
    move(workOrder, 'cancelled', req.user, { type: 'cancelled', note: reason, extra: { cancelledAt: nowIso(), cancelReason: reason } })
    notifyWorkOrder(workOrder, [workOrder.assigneeId], 'work_order.cancelled', req.user)
    audit(req.user, 'work_order.cancelled', 'work_order', workOrder.id, { reason })
    save()
    sendData(res, present(workOrder, req.user))
  }),
)

router.post(
  '/:id/follow-up',
  authorize('work-order.execute', 'work-order.create'),
  idempotent(
    handle((req, res) => {
      const parent = load(req)
      if (parent.assigneeId !== req.user.id && !can(req.user, 'work-order.create')) throw forbidden()
      const input = validate(req.body, {
        title: { type: 'string', required: true, min: 3, max: 150 },
        scope: { type: 'text', required: true, min: 5, max: 3000 },
        priority: { type: 'enum', values: PRIORITIES },
        requiredSkillId: { type: 'id', ref: 'skills' },
        dueAt: 'datetime',
      })
      const child = createWorkOrder(
        {
          ...input,
          source: 'inspection',
          parentWorkOrderId: parent.id,
          maintenancePlanId: parent.maintenancePlanId,
          locationId: parent.locationId,
          blockId: parent.blockId,
          assetId: parent.assetId,
          supervisorId: parent.supervisorId,
          priority: input.priority ?? parent.priority,
        },
        req.user,
      )
      addWorkOrderUpdate(parent, req.user.id, { type: 'follow_up_created', metadata: { workOrderId: child.id, referenceNo: child.referenceNo } })
      if (child.priority === 'emergency') notifyWorkOrder(child, adminIds(child.societyId), 'work_order.emergency_follow_up', req.user, 'critical')
      save()
      sendData(res, present(child, req.user), 201)
    }),
  ),
)

registerCrud(router, workOrderDef)

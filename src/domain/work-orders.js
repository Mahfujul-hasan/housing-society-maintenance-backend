import { audit } from '../core/audit.js'
import { filter, findById, findOne, insert } from '../core/db.js'
import { fieldError, unprocessable } from '../core/http.js'
import { notify } from '../core/notify.js'
import { newId, nextReference } from '../core/refs.js'
import { addMinutes, nowIso } from '../core/time.js'
import { WORKFORCE_ROLES } from '../auth/permissions.js'
import {
  COMPLAINT_MACHINE,
  addComplaintEvent,
  transitionComplaint,
} from './complaint-machine.js'
import { defaultSupervisorForBlock } from './recipients.js'

export const WORK_ORDER_STATUSES = [
  'unassigned',
  'assigned',
  'accepted',
  'in_progress',
  'paused',
  'submitted',
  'closed',
  'cancelled',
]
export const WORK_ORDER_OPEN = ['unassigned', 'assigned', 'accepted', 'in_progress', 'paused']
export const WORK_ORDER_SOURCES = ['complaint', 'preventive', 'inspection', 'emergency', 'direct']
export const PAUSE_REASONS = ['materials', 'access', 'weather', 'safety', 'other']

export const WORK_ORDER_MACHINE = {
  unassigned: ['assigned', 'cancelled'],
  assigned: ['assigned', 'accepted', 'unassigned', 'cancelled'],
  accepted: ['assigned', 'in_progress', 'cancelled'],
  in_progress: ['paused', 'submitted', 'cancelled'],
  paused: ['in_progress', 'cancelled'],
  submitted: ['closed', 'in_progress'],
  closed: [],
  cancelled: [],
}

const DEFAULT_DUE_MINUTES = { emergency: 120, high: 360, medium: 1440, low: 4320 }

export const CHECKLIST_ITEM_RULE = {
  type: 'object',
  shape: {
    label: { type: 'string', required: true, max: 200 },
    labelBn: { type: 'string', max: 200 },
    required: { type: 'boolean', default: true },
    readingUnit: { type: 'string', max: 20 },
  },
}

export const MATERIAL_RULE = {
  type: 'object',
  shape: {
    name: { type: 'string', required: true, max: 120 },
    quantity: { type: 'number', min: 0 },
    unit: { type: 'string', max: 20 },
  },
}

export const buildChecklist = (items = []) =>
  items.map((item) => ({
    id: newId(),
    label: item.label,
    labelBn: item.labelBn ?? null,
    required: item.required ?? true,
    readingUnit: item.readingUnit ?? null,
    done: false,
    reading: null,
    note: null,
    doneAt: null,
    doneBy: null,
  }))

export function isWorkOrderOverdue(workOrder, now = Date.now()) {
  return WORK_ORDER_OPEN.includes(workOrder.status) && Boolean(workOrder.dueAt) && Date.parse(workOrder.dueAt) < now
}

export function addWorkOrderUpdate(workOrder, actorId, { type, note = null, attachments = [], metadata = null }) {
  insert('work-order-updates', {
    id: newId(),
    societyId: workOrder.societyId,
    workOrderId: workOrder.id,
    type,
    note,
    attachments,
    metadata,
    actorId,
    createdAt: nowIso(),
  })
}

/**
 * Assignee must be an active workforce member. Skill-restricted work needs the
 * skill unless an override reason is captured (doc §6.2.1).
 */
export function validateAssignee(societyId, assigneeId, requiredSkillId, overrideReason) {
  const user = findById('users', assigneeId)
  if (!user || user.societyId !== societyId || user.status !== 'active' || !WORKFORCE_ROLES.includes(user.role)) {
    throw fieldError('assigneeId', 'must be an active staff member')
  }
  const profile = findOne('staff-profiles', (row) => row.userId === assigneeId && !row.deletedAt)
  if (!profile?.isActive) throw fieldError('assigneeId', 'has no active staff profile')
  if (requiredSkillId && !profile.skillIds?.includes(requiredSkillId) && !overrideReason) {
    throw unprocessable('Validation failed', [
      { field: 'assigneeId', message: 'does not have the required skill; provide overrideReason to assign anyway' },
    ])
  }
  return profile
}

export function createWorkOrder(input, actor) {
  const stamp = nowIso()
  const location = input.locationId ? findById('locations', input.locationId) : null
  const asset = input.assetId ? findById('assets', input.assetId) : null
  const blockId = input.blockId ?? location?.blockId ?? asset?.blockId ?? null
  const priority = input.priority ?? 'medium'
  const societyId = actor.societyId

  if (input.assigneeId) validateAssignee(societyId, input.assigneeId, input.requiredSkillId, input.overrideReason)

  const workOrder = {
    id: newId(),
    societyId,
    referenceNo: nextReference('WO'),
    title: input.title,
    scope: input.scope,
    source: input.source ?? 'direct',
    complaintId: input.complaintId ?? null,
    maintenancePlanId: input.maintenancePlanId ?? null,
    incidentId: input.incidentId ?? null,
    parentWorkOrderId: input.parentWorkOrderId ?? null,
    locationId: input.locationId ?? asset?.locationId ?? null,
    blockId,
    assetId: input.assetId ?? null,
    priority,
    requiredSkillId: input.requiredSkillId ?? null,
    status: input.assigneeId ? 'assigned' : 'unassigned',
    assigneeId: input.assigneeId ?? null,
    teamId: input.teamId ?? null,
    supervisorId: input.supervisorId ?? defaultSupervisorForBlock(societyId, blockId),
    dueAt: input.dueAt ?? addMinutes(stamp, DEFAULT_DUE_MINUTES[priority] ?? 1440),
    checklist: buildChecklist(input.checklist),
    materials: input.materials ?? [],
    safetyNotes: input.safetyNotes ?? null,
    attachments: input.attachments ?? [],
    pause: null,
    completion: null,
    verification: null,
    verificationHistory: [],
    returnCount: 0,
    assignedAt: input.assigneeId ? stamp : null,
    acceptedAt: null,
    startedAt: null,
    submittedAt: null,
    closedAt: null,
    cancelledAt: null,
    cancelReason: null,
    overdueNotifiedAt: null,
    dueSoonNotifiedAt: null,
    createdAt: stamp,
    updatedAt: stamp,
    createdBy: actor.id ?? null,
  }

  insert('work-orders', workOrder)
  addWorkOrderUpdate(workOrder, actor.id ?? null, { type: 'created' })
  if (input.overrideReason && input.assigneeId) {
    audit(actor, 'work_order.skill_override', 'work_order', workOrder.id, { reason: input.overrideReason })
  }
  audit(actor, 'work_order.created', 'work_order', workOrder.id, { metadata: { source: workOrder.source } })

  const recipients = workOrder.assigneeId ? [workOrder.assigneeId] : [workOrder.supervisorId]
  notify(recipients, {
    societyId,
    type: workOrder.assigneeId ? 'work_order.assigned' : 'work_order.unassigned_created',
    params: { referenceNo: workOrder.referenceNo, title: workOrder.title },
    entityType: 'work_order',
    entityId: workOrder.id,
    priority: priority === 'emergency' ? 'critical' : priority === 'high' ? 'important' : 'normal',
    actorId: actor.id,
  })
  return workOrder
}

const SYNC_TARGET = { started: 'in_progress', returned: 'in_progress', submitted: 'resolved', closed: 'closed' }

/**
 * Keeps the linked complaint in step with its work orders without erasing
 * complaint history: resolved once every linked order is submitted/closed,
 * closed once every linked order is verified.
 */
export function syncComplaintFromWorkOrder(workOrder, event, actor) {
  if (!workOrder.complaintId) return
  const complaint = findById('complaints', workOrder.complaintId)
  const target = SYNC_TARGET[event]
  if (!complaint || !target || complaint.status === target) return

  const siblings = filter('work-orders', (row) => row.complaintId === complaint.id && row.status !== 'cancelled')
  if (target === 'resolved' && siblings.some((row) => !['submitted', 'closed'].includes(row.status))) return
  if (target === 'closed' && siblings.some((row) => row.status !== 'closed')) return

  const path = target === 'closed' && complaint.status !== 'resolved' ? ['resolved', 'closed'] : [target]
  for (const step of path) {
    if (!COMPLAINT_MACHINE[complaint.status]?.includes(step)) return
    transitionComplaint(complaint, step, actor, { note: `Work order ${workOrder.referenceNo}: ${event}` })
  }

  notify([complaint.reporterId], {
    societyId: complaint.societyId,
    type: target === 'closed' ? 'complaint.closed' : 'complaint.status_changed',
    params: { referenceNo: complaint.referenceNo, status: complaint.status },
    entityType: 'complaint',
    entityId: complaint.id,
    actorId: actor.id,
  })
  if (target === 'closed') {
    addComplaintEvent(complaint, { type: 'work_order_verified', actorId: actor.id ?? null, metadata: { workOrderId: workOrder.id } })
  }
}

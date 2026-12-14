import { can, canAny } from '../auth/context.js'
import { authorize } from '../auth/middleware.js'
import { audit } from '../core/audit.js'
import { ATTACHMENT_IDS_RULE, resolveAttachments } from '../core/attachments.js'
import { createRouter, getVisible, registerCrud } from '../core/crud.js'
import { filter, findById, insert, save } from '../core/db.js'
import { conflict, fieldError, forbidden, handle, sendData } from '../core/http.js'
import { idempotent } from '../core/idempotency.js'
import { notify } from '../core/notify.js'
import { summary, userSummary } from '../core/present.js'
import { newId, nextReference } from '../core/refs.js'
import { DAY_MS, nowIso } from '../core/time.js'
import { validate } from '../core/validate.js'
import { assertStatus } from '../core/workflow.js'
import {
  COMPLAINT_TERMINAL,
  PRIORITIES,
  addComplaintEvent,
  transitionComplaint,
} from '../domain/complaint-machine.js'
import { adminIds, defaultSupervisorForBlock, supervisorsForBlock } from '../domain/recipients.js'
import { complaintSla, computeSlaDue, isComplaintOverdue } from '../domain/sla.js'
import { societySettings } from '../domain/society.js'
import { CHECKLIST_ITEM_RULE, MATERIAL_RULE, createWorkOrder, validateAssignee } from '../domain/work-orders.js'

const READ = ['complaint.view.all', 'complaint.view.scoped', 'complaint.view.own']
const SOURCE_BY_ROLE = { tenant: 'resident', owner: 'resident', security: 'security', supervisor: 'supervisor', 'society-admin': 'office', staff: 'staff' }

const withinReopenWindow = (complaint) =>
  complaint.closedAt &&
  Date.now() - Date.parse(complaint.closedAt) <= societySettings(complaint.societyId).reopenWindowDays * DAY_MS

/** Server-computed list of actions the viewer may take now — the UI renders buttons from it. */
export function complaintActions(complaint, user) {
  const status = complaint.status
  const isReporter = complaint.reporterId === user.id
  const actions = []
  const when = (condition, action) => condition && actions.push(action)

  if (can(user, 'complaint.review')) {
    when(['submitted', 'reopened'].includes(status), 'start_review')
    when(['submitted', 'under_review'].includes(status), 'request_info')
    when(['submitted', 'under_review', 'reopened'].includes(status), 'accept')
    when(['submitted', 'under_review', 'need_information', 'accepted'].includes(status), 'merge')
    when(!COMPLAINT_TERMINAL.includes(status), 'update_triage')
  }
  when(can(user, 'complaint.reject') && ['submitted', 'under_review', 'need_information', 'reopened'].includes(status), 'reject')
  when(can(user, 'complaint.assign') && ['accepted', 'assigned', 'reopened'].includes(status), 'assign')
  when(
    can(user, 'complaint.assign') && can(user, 'work-order.create') && ['accepted', 'assigned', 'reopened'].includes(status),
    'convert_to_work_order',
  )
  when(can(user, 'complaint.close') && status === 'resolved', 'close')
  when(isReporter && status === 'need_information', 'provide_info')
  when(isReporter && ['submitted', 'need_information'].includes(status), 'edit')
  when(status === 'closed' && ((isReporter && withinReopenWindow(complaint)) || can(user, 'complaint.review')), 'reopen')
  when(isReporter && status === 'closed' && !complaint.feedback && complaint.closureReason !== 'duplicate', 'give_feedback')
  when(can(user, 'complaint.comment') && status !== 'rejected', 'comment')
  when(can(user, 'complaint.comment.internal'), 'comment_internal')
  return actions
}

export const complaintDef = {
  name: 'complaints',
  entity: 'complaint',
  label: 'Complaint',
  permissions: { read: READ },
  scope: (user) => {
    if (can(user, 'complaint.view.all')) return null
    const scoped = can(user, 'complaint.view.scoped')
    const own = can(user, 'complaint.view.own')
    return (row) =>
      row.reporterId === user.id ||
      (scoped && (user.zoneIds.includes(row.blockId) || row.supervisorId === user.id || row.assigneeId === user.id)) ||
      (own && row.shareWithOwner && user.ownedPropertyIds.includes(row.propertyId))
  },
  filters: [
    'status',
    'priority',
    'categoryId',
    'blockId',
    'locationId',
    'propertyId',
    'reporterId',
    'assigneeId',
    'supervisorId',
    'teamId',
    'source',
    'isEmergency',
    'escalationLevel',
  ],
  customFilters: {
    overdue: (row, value) => isComplaintOverdue(row) === (value === 'true'),
    escalated: (row, value) => ((row.escalationLevel ?? 0) >= 2) === (value === 'true'),
    mine: (row, value, { user }) => value !== 'true' || row.reporterId === user.id,
    /** Complaints other people shared with me (owners see tenants' shared complaints). */
    shared: (row, value, { user }) => value !== 'true' || row.reporterId !== user.id,
    feedback: (row, value) =>
      value === 'given' ? Boolean(row.feedback) : value === 'missing' ? row.status === 'closed' && !row.feedback && row.closureReason !== 'duplicate' : true,
  },
  search: ['referenceNo', 'title', 'description', 'locationDetail'],
  present: (complaint, viewer) => ({
    ...complaint,
    category: summary('complaint-categories', complaint.categoryId),
    block: summary('blocks', complaint.blockId),
    location: summary('locations', complaint.locationId, ['id', 'code', 'name', 'nameBn', 'type']),
    property: summary('properties', complaint.propertyId, ['id', 'unitCode']),
    reporter: userSummary(complaint.reporterId, viewer),
    assignee: userSummary(complaint.assigneeId, viewer),
    supervisor: userSummary(complaint.supervisorId, viewer),
    team: summary('teams', complaint.teamId),
    sla: complaintSla(complaint),
    isOverdue: isComplaintOverdue(complaint),
    allowedActions: complaintActions(complaint, viewer),
  }),
}

const present = (complaint, user) => complaintDef.present({ ...complaint }, user)

function opsRecipients(complaint) {
  return [...adminIds(complaint.societyId), ...supervisorsForBlock(complaint.societyId, complaint.blockId), complaint.supervisorId]
}

function notifyComplaint(complaint, recipients, type, actor, extra = {}) {
  notify(recipients, {
    societyId: complaint.societyId,
    type,
    params: { referenceNo: complaint.referenceNo, title: complaint.title, ...extra.params },
    entityType: 'complaint',
    entityId: complaint.id,
    priority: extra.priority ?? (complaint.priority === 'emergency' ? 'critical' : 'normal'),
    actorId: actor.id,
  })
}

function addComment(complaint, user, { body, attachments = [], visibility = 'public' }) {
  const comment = {
    id: newId(),
    societyId: complaint.societyId,
    complaintId: complaint.id,
    authorId: user.id,
    body,
    attachments,
    visibility,
    createdAt: nowIso(),
  }
  insert('complaint-comments', comment)
  addComplaintEvent(complaint, { type: 'comment', actorId: user.id, visibility, metadata: { commentId: comment.id } })
  return comment
}

function applyPriority(complaint, priority, reason, user) {
  if (!priority || priority === complaint.priority) return
  if (!reason) throw fieldError('priorityReason', 'is required when changing priority')
  const previous = complaint.priority
  Object.assign(complaint, { priority, ...computeSlaDue(complaint.societyId, priority, complaint.createdAt) })
  addComplaintEvent(complaint, { type: 'priority_changed', actorId: user.id, note: reason, metadata: { from: previous, to: priority } })
  audit(user, 'complaint.priority_changed', 'complaint', complaint.id, { changes: { priority: { from: previous, to: priority } }, reason })
}

const load = (req) => getVisible(complaintDef, req.params.id, req.user)
const requireReporter = (complaint, user) => {
  if (complaint.reporterId !== user.id) throw forbidden('Only the person who reported this complaint can do this')
}

const CREATE_SCHEMA = {
  title: { type: 'string', required: true, min: 3, max: 150 },
  description: { type: 'text', required: true, min: 5, max: 3000 },
  categoryId: { type: 'id', required: true, ref: 'complaint-categories' },
  propertyId: { type: 'id', ref: 'properties' },
  locationId: { type: 'id', ref: 'locations' },
  blockId: { type: 'id', ref: 'blocks' },
  locationDetail: { type: 'string', max: 255 },
  suggestedPriority: { type: 'enum', values: PRIORITIES },
  isEmergency: { type: 'boolean', default: false },
  shareWithOwner: { type: 'boolean', default: false },
  preferredVisitTime: { type: 'string', max: 100 },
  attachmentIds: ATTACHMENT_IDS_RULE,
}

export const router = createRouter()

router.post(
  '/',
  authorize('complaint.create'),
  idempotent(
    handle((req, res) => {
      const user = req.user
      const input = validate(req.body, CREATE_SCHEMA)

      if (input.propertyId && !can(user, 'property.view.all') && !user.propertyIds.includes(input.propertyId)) {
        throw forbidden('You can only report issues for a property you belong to')
      }
      if (!input.propertyId && !input.locationId && !input.blockId) {
        throw fieldError('locationId', 'select your property, a block or a society location')
      }

      const property = findById('properties', input.propertyId)
      const location = findById('locations', input.locationId)
      const category = findById('complaint-categories', input.categoryId)
      const blockId = input.blockId ?? property?.blockId ?? location?.blockId ?? null
      const priority = input.isEmergency ? 'emergency' : (input.suggestedPriority ?? category.defaultPriority ?? 'medium')
      const stamp = nowIso()

      const complaint = {
        id: newId(),
        societyId: user.societyId,
        referenceNo: nextReference('CMP'),
        title: input.title,
        description: input.description,
        categoryId: input.categoryId,
        propertyId: input.propertyId ?? null,
        locationId: input.locationId ?? null,
        blockId,
        locationDetail: input.locationDetail ?? null,
        priority,
        suggestedPriority: input.suggestedPriority ?? null,
        isEmergency: input.isEmergency,
        shareWithOwner: input.shareWithOwner,
        preferredVisitTime: input.preferredVisitTime ?? null,
        attachments: resolveAttachments(input.attachmentIds, user),
        source: SOURCE_BY_ROLE[user.role] ?? 'resident',
        reporterId: user.id,
        status: 'submitted',
        assigneeId: null,
        teamId: null,
        supervisorId: defaultSupervisorForBlock(user.societyId, blockId),
        workOrderIds: [],
        duplicateOfId: null,
        linkedComplaintIds: [],
        rejectionReason: null,
        closureReason: null,
        resolutionNote: null,
        firstResponseAt: null,
        resolvedAt: null,
        closedAt: null,
        reopenCount: 0,
        escalationLevel: 0,
        escalatedAt: null,
        feedback: null,
        ...computeSlaDue(user.societyId, priority, stamp),
        statusChangedAt: stamp,
        createdAt: stamp,
        updatedAt: stamp,
        createdBy: user.id,
      }

      insert('complaints', complaint)
      addComplaintEvent(complaint, { type: 'created', actorId: user.id, toStatus: 'submitted' })
      notifyComplaint(complaint, [user.id], 'complaint.received', { id: null })
      if (complaint.isEmergency) {
        notifyComplaint(complaint, [...opsRecipients(complaint), ...supervisorsForBlock(user.societyId, null)], 'complaint.emergency', user, { priority: 'critical' })
      } else {
        notifyComplaint(complaint, opsRecipients(complaint), 'complaint.new', user)
      }
      audit(user, 'complaint.created', 'complaint', complaint.id)
      save()
      sendData(res, present(complaint, user), 201)
    }),
  ),
)

router.patch(
  '/:id',
  authorize('complaint.create', 'complaint.review'),
  handle((req, res) => {
    const complaint = load(req)
    const user = req.user

    if (can(user, 'complaint.review')) {
      if (COMPLAINT_TERMINAL.includes(complaint.status)) throw conflict('Closed or rejected complaints cannot be edited')
      const changes = validate(
        req.body,
        {
          title: { type: 'string', min: 3, max: 150 },
          categoryId: { type: 'id', ref: 'complaint-categories' },
          locationId: { type: 'id', ref: 'locations' },
          blockId: { type: 'id', ref: 'blocks' },
          locationDetail: { type: 'string', max: 255 },
          priority: { type: 'enum', values: PRIORITIES },
          priorityReason: { type: 'string', max: 500 },
        },
        { partial: true },
      )
      const { priority, priorityReason, ...rest } = changes
      applyPriority(complaint, priority, priorityReason, user)
      if (rest.categoryId && rest.categoryId !== complaint.categoryId) {
        addComplaintEvent(complaint, { type: 'recategorized', actorId: user.id, metadata: { from: complaint.categoryId, to: rest.categoryId } })
      }
      Object.assign(complaint, rest, { updatedAt: nowIso(), updatedBy: user.id })
    } else {
      requireReporter(complaint, user)
      assertStatus(complaint, ['submitted', 'need_information'], 'complaint', 'edit')
      const changes = validate(
        req.body,
        {
          title: { type: 'string', min: 3, max: 150 },
          description: { type: 'text', min: 5, max: 3000 },
          locationDetail: { type: 'string', max: 255 },
          preferredVisitTime: { type: 'string', max: 100 },
          attachmentIds: ATTACHMENT_IDS_RULE,
        },
        { partial: true },
      )
      const { attachmentIds, ...rest } = changes
      if (attachmentIds) rest.attachments = resolveAttachments(attachmentIds, user)
      Object.assign(complaint, rest, { updatedAt: nowIso(), updatedBy: user.id })
    }
    save()
    sendData(res, present(complaint, user))
  }),
)

router.post(
  '/:id/start-review',
  authorize('complaint.review'),
  handle((req, res) => {
    const complaint = load(req)
    transitionComplaint(complaint, 'under_review', req.user)
    save()
    sendData(res, present(complaint, req.user))
  }),
)

router.post(
  '/:id/request-info',
  authorize('complaint.review'),
  handle((req, res) => {
    const complaint = load(req)
    const { message } = validate(req.body, { message: { type: 'text', required: true, min: 3, max: 2000 } })
    transitionComplaint(complaint, 'need_information', req.user, { note: message })
    addComment(complaint, req.user, { body: message })
    notifyComplaint(complaint, [complaint.reporterId], 'complaint.need_information', req.user)
    save()
    sendData(res, present(complaint, req.user))
  }),
)

router.post(
  '/:id/provide-info',
  authorize('complaint.create'),
  handle((req, res) => {
    const complaint = load(req)
    requireReporter(complaint, req.user)
    const input = validate(req.body, { message: { type: 'text', required: true, min: 2, max: 2000 }, attachmentIds: ATTACHMENT_IDS_RULE })
    const attachments = resolveAttachments(input.attachmentIds, req.user)
    transitionComplaint(complaint, 'under_review', req.user, { note: input.message })
    addComment(complaint, req.user, { body: input.message, attachments })
    complaint.attachments = [...complaint.attachments, ...attachments]
    notifyComplaint(complaint, opsRecipients(complaint), 'complaint.info_provided', req.user)
    save()
    sendData(res, present(complaint, req.user))
  }),
)

router.post(
  '/:id/accept',
  authorize('complaint.review'),
  handle((req, res) => {
    const complaint = load(req)
    const input = validate(req.body, {
      priority: { type: 'enum', values: PRIORITIES },
      priorityReason: { type: 'string', max: 500 },
      note: { type: 'text', max: 2000 },
    })
    applyPriority(complaint, input.priority, input.priorityReason ?? (input.priority ? 'Set during review' : null), req.user)
    transitionComplaint(complaint, 'accepted', req.user, { note: input.note ?? null })
    notifyComplaint(complaint, [complaint.reporterId], 'complaint.accepted', req.user)
    save()
    sendData(res, present(complaint, req.user))
  }),
)

router.post(
  '/:id/reject',
  authorize('complaint.reject'),
  handle((req, res) => {
    const complaint = load(req)
    const { reason } = validate(req.body, { reason: { type: 'text', required: true, min: 5, max: 1000 } })
    transitionComplaint(complaint, 'rejected', req.user, { note: reason, extra: { rejectionReason: reason } })
    notifyComplaint(complaint, [complaint.reporterId], 'complaint.rejected', req.user, { params: { reason } })
    audit(req.user, 'complaint.rejected', 'complaint', complaint.id, { reason })
    save()
    sendData(res, present(complaint, req.user))
  }),
)

router.post(
  '/:id/merge',
  authorize('complaint.review'),
  handle((req, res) => {
    const complaint = load(req)
    const input = validate(req.body, { targetId: { type: 'id', required: true }, note: { type: 'text', max: 1000 } })
    if (input.targetId === complaint.id) throw fieldError('targetId', 'cannot merge a complaint into itself')
    const target = getVisible(complaintDef, input.targetId, req.user)
    if (target.status === 'rejected' || target.duplicateOfId) throw fieldError('targetId', 'must be an active, non-duplicate complaint')

    // Duplicates are linked, never silently deleted (doc §6.1.1).
    transitionComplaint(complaint, 'closed', req.user, {
      note: input.note ?? `Duplicate of ${target.referenceNo}`,
      extra: { duplicateOfId: target.id, closureReason: 'duplicate' },
    })
    target.linkedComplaintIds = [...new Set([...(target.linkedComplaintIds ?? []), complaint.id])]
    addComplaintEvent(target, { type: 'duplicate_linked', actorId: req.user.id, metadata: { complaintId: complaint.id } })
    notifyComplaint(complaint, [complaint.reporterId], 'complaint.merged', req.user, { params: { targetReferenceNo: target.referenceNo } })
    audit(req.user, 'complaint.merged', 'complaint', complaint.id, { metadata: { targetId: target.id } })
    save()
    sendData(res, present(complaint, req.user))
  }),
)

router.post(
  '/:id/assign',
  authorize('complaint.assign'),
  handle((req, res) => {
    const complaint = load(req)
    const input = validate(req.body, {
      supervisorId: { type: 'id', ref: 'users' },
      teamId: { type: 'id', ref: 'teams' },
      assigneeId: { type: 'id', ref: 'users' },
      note: { type: 'text', max: 1000 },
    })
    if (!input.supervisorId && !input.teamId && !input.assigneeId) {
      throw fieldError('assigneeId', 'choose a supervisor, team or staff member')
    }
    if (input.supervisorId && findById('users', input.supervisorId)?.role !== 'supervisor') {
      throw fieldError('supervisorId', 'must be a supervisor')
    }
    if (input.assigneeId) validateAssignee(req.user.societyId, input.assigneeId, null, null)

    const previous = { supervisorId: complaint.supervisorId, teamId: complaint.teamId, assigneeId: complaint.assigneeId }
    transitionComplaint(complaint, 'assigned', req.user, {
      note: input.note ?? null,
      extra: {
        supervisorId: input.supervisorId ?? complaint.supervisorId,
        teamId: input.teamId ?? complaint.teamId,
        assigneeId: input.assigneeId ?? complaint.assigneeId,
      },
    })
    notifyComplaint(complaint, [complaint.assigneeId, complaint.supervisorId], 'complaint.assigned', req.user)
    notifyComplaint(complaint, [complaint.reporterId], 'complaint.status_changed', req.user, { params: { status: 'assigned' } })
    audit(req.user, 'complaint.assigned', 'complaint', complaint.id, {
      changes: {
        supervisorId: { from: previous.supervisorId, to: complaint.supervisorId },
        teamId: { from: previous.teamId, to: complaint.teamId },
        assigneeId: { from: previous.assigneeId, to: complaint.assigneeId },
      },
    })
    save()
    sendData(res, present(complaint, req.user))
  }),
)

router.post(
  '/:id/convert-to-work-order',
  authorize('complaint.assign'),
  authorize('work-order.create'),
  idempotent(
    handle((req, res) => {
      const complaint = load(req)
      assertStatus(complaint, ['accepted', 'assigned', 'reopened'], 'complaint', 'create a work order for')
      const input = validate(req.body, {
        title: { type: 'string', max: 150 },
        scope: { type: 'text', required: true, min: 5, max: 3000 },
        priority: { type: 'enum', values: PRIORITIES },
        assigneeId: { type: 'id', ref: 'users' },
        teamId: { type: 'id', ref: 'teams' },
        requiredSkillId: { type: 'id', ref: 'skills' },
        overrideReason: { type: 'string', max: 500 },
        dueAt: 'datetime',
        checklist: { type: 'array', of: CHECKLIST_ITEM_RULE, max: 30 },
        materials: { type: 'array', of: MATERIAL_RULE, max: 30 },
        safetyNotes: { type: 'text', max: 1000 },
      })

      const workOrder = createWorkOrder(
        {
          ...input,
          title: input.title ?? complaint.title,
          source: 'complaint',
          complaintId: complaint.id,
          locationId: complaint.locationId,
          blockId: complaint.blockId,
          priority: input.priority ?? complaint.priority,
          supervisorId: complaint.supervisorId,
          dueAt: input.dueAt ?? complaint.resolutionDueAt,
          attachments: complaint.attachments,
        },
        req.user,
      )

      complaint.workOrderIds = [...complaint.workOrderIds, workOrder.id]
      const owner = { assigneeId: workOrder.assigneeId ?? complaint.assigneeId, teamId: workOrder.teamId ?? complaint.teamId }
      if (complaint.status === 'assigned') Object.assign(complaint, owner, { updatedAt: nowIso() })
      else transitionComplaint(complaint, 'assigned', req.user, { extra: owner })
      addComplaintEvent(complaint, {
        type: 'work_order_linked',
        actorId: req.user.id,
        visibility: 'internal',
        metadata: { workOrderId: workOrder.id, referenceNo: workOrder.referenceNo },
      })
      notifyComplaint(complaint, [complaint.reporterId], 'complaint.status_changed', req.user, { params: { status: 'assigned' } })
      save()
      sendData(res, { complaint: present(complaint, req.user), workOrder: { id: workOrder.id, referenceNo: workOrder.referenceNo, status: workOrder.status } }, 201)
    }),
  ),
)

router.post(
  '/:id/close',
  authorize('complaint.close'),
  handle((req, res) => {
    const complaint = load(req)
    const { resolutionNote } = validate(req.body, { resolutionNote: { type: 'text', max: 2000 } })
    transitionComplaint(complaint, 'closed', req.user, { note: resolutionNote ?? null, extra: { resolutionNote: resolutionNote ?? null, closureReason: 'resolved' } })
    notifyComplaint(complaint, [complaint.reporterId], 'complaint.closed', req.user)
    audit(req.user, 'complaint.closed', 'complaint', complaint.id)
    save()
    sendData(res, present(complaint, req.user))
  }),
)

router.post(
  '/:id/reopen',
  authorize('complaint.create', 'complaint.review'),
  handle((req, res) => {
    const complaint = load(req)
    const { reason } = validate(req.body, { reason: { type: 'text', required: true, min: 5, max: 1000 } })
    const isReporter = complaint.reporterId === req.user.id
    if (!can(req.user, 'complaint.review')) {
      requireReporter(complaint, req.user)
      if (!withinReopenWindow(complaint)) throw conflict('The reopen window for this complaint has passed')
    }
    if (complaint.closureReason === 'duplicate') throw conflict('Duplicate complaints cannot be reopened; follow the original instead')

    transitionComplaint(complaint, 'reopened', req.user, {
      note: reason,
      extra: {
        reopenCount: (complaint.reopenCount ?? 0) + 1,
        resolvedAt: null,
        escalationLevel: 0,
        ...computeSlaDue(complaint.societyId, complaint.priority, nowIso()),
      },
    })
    notifyComplaint(complaint, opsRecipients(complaint), 'complaint.reopened', req.user, { priority: 'important' })
    audit(req.user, 'complaint.reopened', 'complaint', complaint.id, { reason, metadata: { byReporter: isReporter } })
    save()
    sendData(res, present(complaint, req.user))
  }),
)

router.post(
  '/:id/feedback',
  authorize('complaint.feedback'),
  handle((req, res) => {
    const complaint = load(req)
    requireReporter(complaint, req.user)
    assertStatus(complaint, ['closed'], 'complaint', 'rate')
    if (complaint.feedback) throw conflict('Feedback has already been submitted')
    const input = validate(req.body, {
      rating: { type: 'integer', required: true, min: 1, max: 5 },
      comment: { type: 'text', max: 1000 },
    })
    complaint.feedback = { rating: input.rating, comment: input.comment ?? null, submittedAt: nowIso() }
    complaint.updatedAt = nowIso()
    addComplaintEvent(complaint, { type: 'feedback', actorId: req.user.id, metadata: { rating: input.rating } })
    const recipients = input.rating <= 2 ? [complaint.supervisorId, ...adminIds(complaint.societyId)] : [complaint.supervisorId]
    notifyComplaint(complaint, recipients, 'complaint.feedback_received', req.user, { params: { rating: input.rating } })
    save()
    sendData(res, present(complaint, req.user))
  }),
)

router.get(
  '/:id/timeline',
  authorize(READ),
  handle((req, res) => {
    const complaint = load(req)
    const internal = can(req.user, 'complaint.comment.internal')
    const events = filter('complaint-events', (row) => row.complaintId === complaint.id && (internal || row.visibility === 'public'))
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      .map((row) => ({ ...row, actor: userSummary(row.actorId, req.user) }))
    sendData(res, events)
  }),
)

router.get(
  '/:id/comments',
  authorize(READ),
  handle((req, res) => {
    const complaint = load(req)
    const internal = can(req.user, 'complaint.comment.internal')
    const comments = filter('complaint-comments', (row) => row.complaintId === complaint.id && (internal || row.visibility === 'public'))
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      .map((row) => ({ ...row, author: userSummary(row.authorId, req.user) }))
    sendData(res, comments)
  }),
)

router.post(
  '/:id/comments',
  authorize('complaint.comment', 'complaint.comment.internal'),
  handle((req, res) => {
    const complaint = load(req)
    const input = validate(req.body, {
      body: { type: 'text', required: true, min: 1, max: 2000 },
      attachmentIds: ATTACHMENT_IDS_RULE,
      visibility: { type: 'enum', values: ['public', 'internal'], default: 'public' },
    })
    const permission = input.visibility === 'internal' ? 'complaint.comment.internal' : 'complaint.comment'
    if (!canAny(req.user, [permission])) throw forbidden()
    if (complaint.status === 'rejected' && input.visibility === 'public') throw conflict('Rejected complaints are closed for comments')

    const comment = addComment(complaint, req.user, {
      body: input.body,
      attachments: resolveAttachments(input.attachmentIds, req.user),
      visibility: input.visibility,
    })
    const fromReporter = complaint.reporterId === req.user.id
    if (fromReporter) notifyComplaint(complaint, [complaint.assigneeId, complaint.supervisorId], 'complaint.comment_added', req.user)
    else if (input.visibility === 'public') notifyComplaint(complaint, [complaint.reporterId], 'complaint.comment_added', req.user)
    complaint.updatedAt = nowIso()
    save()
    sendData(res, { ...comment, author: userSummary(comment.authorId, req.user) }, 201)
  }),
)

registerCrud(router, complaintDef)

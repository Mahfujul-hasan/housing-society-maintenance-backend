import { can, supervisedStaffIds } from '../auth/context.js'
import { authorize } from '../auth/middleware.js'
import { audit } from '../core/audit.js'
import { ATTACHMENT_IDS_RULE, resolveAttachments } from '../core/attachments.js'
import { createRouter, getVisible, registerCrud } from '../core/crud.js'
import { filter, findById, insert, save } from '../core/db.js'
import { conflict, fieldError, forbidden, handle, sendData } from '../core/http.js'
import { notify } from '../core/notify.js'
import { userSummary } from '../core/present.js'
import { newId, nextReference } from '../core/refs.js'
import { addDays, dateRangesOverlap, daysInclusive, nowIso } from '../core/time.js'
import { validate } from '../core/validate.js'
import { assertStatus } from '../core/workflow.js'
import { usersWithPermission, supervisorOfStaff } from '../domain/recipients.js'
import { recomputeRosterWarnings } from '../domain/rosters.js'
import { societyToday } from '../domain/society.js'
import { presentAssignment } from './rosters.module.js'

export const LEAVE_TYPES = ['casual', 'sick', 'annual', 'emergency', 'unpaid', 'other']
const ACTIVE = ['pending', 'recommended', 'clarification_requested', 'approved']

function affectedAssignments(leave) {
  return filter(
    'roster-assignments',
    (row) => row.staffId === leave.staffId && row.status !== 'replaced' && row.date >= leave.startDate && row.date <= leave.endDate,
  )
}

export function leaveActions(leave, user) {
  const own = leave.staffId === user.id
  const actions = []
  const when = (condition, action) => condition && actions.push(action)
  when(!own && can(user, 'leave.recommend') && ['pending', 'clarification_requested'].includes(leave.status), 'recommend')
  when(!own && can(user, 'leave.approve') && ['pending', 'recommended'].includes(leave.status), 'approve')
  when(!own && can(user, 'leave.approve') && ['pending', 'recommended', 'clarification_requested'].includes(leave.status), 'reject')
  when(!own && (can(user, 'leave.approve') || can(user, 'leave.recommend')) && ['pending', 'recommended'].includes(leave.status), 'request_clarification')
  when(own && leave.status === 'clarification_requested', 'clarify')
  when(own && (['pending', 'recommended', 'clarification_requested'].includes(leave.status) || (leave.status === 'approved' && leave.startDate > societyToday(leave.societyId))), 'cancel')
  return actions
}

export const leaveDef = {
  name: 'leave-requests',
  entity: 'leave_request',
  label: 'Leave request',
  permissions: { read: ['leave.view.all', 'leave.view.scoped', 'leave.view.own'] },
  scope: (user) => {
    if (can(user, 'leave.view.all')) return null
    const team = can(user, 'leave.view.scoped') ? supervisedStaffIds(user) : new Set()
    return (row) => row.staffId === user.id || team.has(row.staffId)
  },
  filters: ['status', 'type', 'staffId'],
  customFilters: {
    /** true = my own requests, false = everyone else's (e.g. requests I have to decide on). */
    mine: (row, value, { user }) => (value === 'true' ? row.staffId === user.id : value === 'false' ? row.staffId !== user.id : true),
    /** Leave that covers this date (YYYY-MM-DD). */
    activeOn: (row, value) => row.startDate <= value && value <= row.endDate,
  },
  search: ['referenceNo', 'reason'],
  dateField: 'startDate',
  present: (leave, viewer, { detail } = {}) => {
    const output = {
      ...leave,
      days: daysInclusive(leave.startDate, leave.endDate),
      staff: userSummary(leave.staffId, viewer),
      recommendation: leave.recommendation ? { ...leave.recommendation, by: userSummary(leave.recommendation.by, viewer) } : null,
      decision: leave.decision ? { ...leave.decision, by: userSummary(leave.decision.by, viewer) } : null,
      allowedActions: leaveActions(leave, viewer),
    }
    if (detail && leave.staffId !== viewer.id) {
      output.affectedAssignments = affectedAssignments(leave).map((row) => presentAssignment(row, viewer))
    }
    return output
  },
}

const present = (leave, user, detail = false) => leaveDef.present({ ...leave }, user, { detail })
const load = (req) => getVisible(leaveDef, req.params.id, req.user)

function addNote(leave, user, note, kind) {
  leave.comments = [...(leave.comments ?? []), { at: nowIso(), by: user.id, kind, note }]
}

function notifyLeave(leave, recipients, type, user, priority = 'normal', params = {}) {
  notify(recipients, { societyId: leave.societyId, type, params: { referenceNo: leave.referenceNo, startDate: leave.startDate, endDate: leave.endDate, ...params }, entityType: 'leave_request', entityId: leave.id, priority, actorId: user.id })
}

function forbidSelfDecision(leave, user) {
  if (leave.staffId === user.id) throw forbidden('You cannot review your own leave request')
}

export const router = createRouter()

router.post(
  '/',
  authorize('leave.request'),
  handle((req, res) => {
    const input = validate(req.body, {
      type: { type: 'enum', required: true, values: LEAVE_TYPES },
      startDate: { type: 'date', required: true },
      endDate: { type: 'date', required: true },
      reason: { type: 'text', required: true, min: 3, max: 1000 },
      attachmentIds: ATTACHMENT_IDS_RULE,
    })
    if (input.endDate < input.startDate) throw fieldError('endDate', 'must be on or after startDate')
    if (input.startDate < addDays(societyToday(req.user.societyId), -7)) throw fieldError('startDate', 'cannot be more than 7 days in the past')
    const overlap = filter('leave-requests', (row) => row.staffId === req.user.id && ACTIVE.includes(row.status) && dateRangesOverlap(row.startDate, row.endDate, input.startDate, input.endDate))
    if (overlap.length) throw conflict('You already have a leave request covering these dates', { referenceNo: overlap[0].referenceNo })

    const stamp = nowIso()
    const leave = {
      id: newId(),
      societyId: req.user.societyId,
      referenceNo: nextReference('LV'),
      staffId: req.user.id,
      type: input.type,
      startDate: input.startDate,
      endDate: input.endDate,
      reason: input.reason,
      attachments: resolveAttachments(input.attachmentIds, req.user),
      status: 'pending',
      recommendation: null,
      decision: null,
      comments: [],
      createdAt: stamp,
      updatedAt: stamp,
      createdBy: req.user.id,
    }
    insert('leave-requests', leave)
    notifyLeave(leave, [supervisorOfStaff(req.user.id)], 'leave.requested', req.user)
    audit(req.user, 'leave.requested', 'leave_request', leave.id)
    save()
    sendData(res, present(leave, req.user), 201)
  }),
)

router.post(
  '/:id/recommend',
  authorize('leave.recommend'),
  handle((req, res) => {
    const leave = load(req)
    forbidSelfDecision(leave, req.user)
    assertStatus(leave, ['pending', 'clarification_requested'], 'leave request', 'recommend')
    const input = validate(req.body, { decision: { type: 'enum', required: true, values: ['recommend', 'not_recommend'] }, note: { type: 'string', max: 500 } })
    Object.assign(leave, { status: 'recommended', recommendation: { decision: input.decision, note: input.note ?? null, by: req.user.id, at: nowIso() }, updatedAt: nowIso() })
    notifyLeave(leave, usersWithPermission(leave.societyId, 'leave.approve'), 'leave.recommended', req.user, 'normal', { decision: input.decision })
    save()
    sendData(res, present(leave, req.user, true))
  }),
)

router.post(
  '/:id/approve',
  authorize('leave.approve'),
  handle((req, res) => {
    const leave = load(req)
    forbidSelfDecision(leave, req.user)
    assertStatus(leave, ['pending', 'recommended'], 'leave request', 'approve')
    const { note } = validate(req.body, { note: { type: 'string', max: 500 } })
    Object.assign(leave, { status: 'approved', decision: { result: 'approved', note: note ?? null, by: req.user.id, at: nowIso() }, updatedAt: nowIso() })

    // Approved leave feeds the roster: affected duties are flagged for replacement (doc §6.5).
    const affected = affectedAssignments(leave)
    const rosterIds = new Set()
    for (const assignment of affected) {
      Object.assign(assignment, { status: 'needs_replacement', updatedAt: nowIso() })
      rosterIds.add(assignment.rosterId)
    }
    for (const rosterId of rosterIds) {
      const roster = findById('rosters', rosterId)
      if (!roster) continue
      roster.status = 'draft'
      roster.updatedAt = nowIso()
      recomputeRosterWarnings(roster)
    }

    notifyLeave(leave, [leave.staffId], 'leave.approved', req.user)
    if (affected.length) {
      notifyLeave(leave, [supervisorOfStaff(leave.staffId)], 'leave.coverage_needed', req.user, 'important', { affectedCount: affected.length })
    }
    audit(req.user, 'leave.approved', 'leave_request', leave.id, { metadata: { affectedAssignments: affected.length } })
    save()
    sendData(res, present(leave, req.user, true))
  }),
)

router.post(
  '/:id/reject',
  authorize('leave.approve'),
  handle((req, res) => {
    const leave = load(req)
    forbidSelfDecision(leave, req.user)
    assertStatus(leave, ['pending', 'recommended', 'clarification_requested'], 'leave request', 'reject')
    const { reason } = validate(req.body, { reason: { type: 'string', required: true, min: 3, max: 500 } })
    Object.assign(leave, { status: 'rejected', decision: { result: 'rejected', note: reason, by: req.user.id, at: nowIso() }, updatedAt: nowIso() })
    notifyLeave(leave, [leave.staffId], 'leave.rejected', req.user, 'normal', { reason })
    audit(req.user, 'leave.rejected', 'leave_request', leave.id, { reason })
    save()
    sendData(res, present(leave, req.user, true))
  }),
)

router.post(
  '/:id/request-clarification',
  authorize('leave.approve', 'leave.recommend'),
  handle((req, res) => {
    const leave = load(req)
    forbidSelfDecision(leave, req.user)
    assertStatus(leave, ['pending', 'recommended'], 'leave request', 'request clarification for')
    const { note } = validate(req.body, { note: { type: 'string', required: true, min: 3, max: 500 } })
    addNote(leave, req.user, note, 'clarification_request')
    Object.assign(leave, { status: 'clarification_requested', updatedAt: nowIso() })
    notifyLeave(leave, [leave.staffId], 'leave.clarification_requested', req.user)
    save()
    sendData(res, present(leave, req.user, true))
  }),
)

router.post(
  '/:id/clarify',
  authorize('leave.request'),
  handle((req, res) => {
    const leave = load(req)
    if (leave.staffId !== req.user.id) throw forbidden()
    assertStatus(leave, ['clarification_requested'], 'leave request', 'clarify')
    const { note } = validate(req.body, { note: { type: 'string', required: true, min: 2, max: 500 } })
    addNote(leave, req.user, note, 'clarification')
    Object.assign(leave, { status: 'pending', updatedAt: nowIso() })
    notifyLeave(leave, [supervisorOfStaff(leave.staffId), leave.recommendation?.by], 'leave.clarified', req.user)
    save()
    sendData(res, present(leave, req.user))
  }),
)

router.post(
  '/:id/cancel',
  authorize('leave.request'),
  handle((req, res) => {
    const leave = load(req)
    if (leave.staffId !== req.user.id) throw forbidden()
    if (!leaveActions(leave, req.user).includes('cancel')) throw conflict('This leave request can no longer be cancelled')
    const { reason } = validate(req.body, { reason: { type: 'string', max: 500 } })
    const wasApproved = leave.status === 'approved'
    Object.assign(leave, { status: 'cancelled', updatedAt: nowIso() })
    if (reason) addNote(leave, req.user, reason, 'cancellation')
    if (wasApproved) notifyLeave(leave, [supervisorOfStaff(leave.staffId)], 'leave.cancelled', req.user)
    audit(req.user, 'leave.cancelled', 'leave_request', leave.id, { reason: reason ?? null })
    save()
    sendData(res, present(leave, req.user))
  }),
)

registerCrud(router, leaveDef)

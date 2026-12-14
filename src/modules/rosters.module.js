import { authorize } from '../auth/middleware.js'
import { audit } from '../core/audit.js'
import { createRouter, getVisible, registerCrud } from '../core/crud.js'
import { filter, findById, insert, removeWhere, save } from '../core/db.js'
import { badRequest, conflict, fieldError, handle, notFound, sendData, sendEmpty } from '../core/http.js'
import { notify } from '../core/notify.js'
import { summary, userSummary } from '../core/present.js'
import { newId } from '../core/refs.js'
import { addDays, daysInclusive, nowIso } from '../core/time.js'
import { validate } from '../core/validate.js'
import { generateRoster, hasBlockingErrors, isOnLeave, shiftInterval } from '../domain/roster-engine.js'
import {
  approvedLeaves,
  priorWorkload,
  publishedAssignments,
  recomputeRosterWarnings,
  rosterAssignments,
  rosterStaffPool,
  societyShifts,
} from '../domain/rosters.js'
import { supervisorOfStaff } from '../domain/recipients.js'
import { societySettings, societyToday } from '../domain/society.js'

const MAX_PERIOD_DAYS = 31

export const rosterDef = {
  name: 'rosters',
  entity: 'roster',
  label: 'Roster',
  permissions: { read: 'roster.view.all' },
  filters: ['status'],
  customFilters: {
    needsReplacement: (row, value) => rosterAssignments(row.id).some((assignment) => assignment.status === 'needs_replacement') === (value === 'true'),
  },
  search: ['name'],
  dateField: 'periodStart',
  defaultSort: '-periodStart',
  present: (roster, viewer, { detail } = {}) => {
    const assignments = rosterAssignments(roster.id)
    const output = {
      ...roster,
      hasUnpublishedChanges: roster.status === 'draft' && roster.publishedVersion > 0,
      assignmentCount: assignments.filter((row) => row.status !== 'replaced').length,
      errorCount: roster.warnings.filter((row) => row.severity === 'error').length,
      warningCount: roster.warnings.filter((row) => row.severity === 'warning').length,
      generatedBy: userSummary(roster.generatedBy, viewer),
      publishedBy: userSummary(roster.publishedBy, viewer),
    }
    if (detail) output.assignments = assignments.map((row) => presentAssignment(row, viewer))
    return output
  },
}

export function presentAssignment(assignment, viewer) {
  return {
    ...assignment,
    staff: userSummary(assignment.staffId, viewer),
    shift: summary('shifts', assignment.shiftId, ['id', 'code', 'name', 'nameBn', 'startTime', 'endTime', 'color']),
    block: summary('blocks', assignment.blockId),
    skill: summary('skills', assignment.skillId),
  }
}

const REQUIREMENT_RULE = {
  type: 'object',
  shape: {
    shiftId: { type: 'id', required: true, ref: 'shifts' },
    blockId: { type: 'id', ref: 'blocks' },
    skillId: { type: 'id', ref: 'skills' },
    headcount: { type: 'integer', required: true, min: 1, max: 50 },
    days: { type: 'array', of: { type: 'integer', min: 0, max: 6 }, unique: true },
  },
}

const load = (req) => getVisible(rosterDef, req.params.id, req.user)

function loadAssignment(roster, assignmentId) {
  const assignment = findById('roster-assignments', assignmentId)
  if (!assignment || assignment.rosterId !== roster.id) throw notFound('Assignment not found')
  return assignment
}

function assertInPeriod(roster, date) {
  if (date < roster.periodStart || date > roster.periodEnd) throw fieldError('date', 'must fall inside the roster period')
}

/** Any edit to a published roster becomes a pending change until it is republished. */
function markChanged(roster, user) {
  Object.assign(roster, { status: 'draft', updatedAt: nowIso(), updatedBy: user.id })
  recomputeRosterWarnings(roster)
}

function rankCandidates(roster, { date, shiftId, skillId, blockId, excludeAssignmentId = null }) {
  const shift = findById('shifts', shiftId)
  if (!shift) throw fieldError('shiftId', 'does not reference an existing record')
  const slot = shiftInterval(date, shift)
  const shifts = new Map(societyShifts(roster.societyId).map((row) => [row.id, row]))
  const leaves = approvedLeaves(roster.societyId, date, date)
  const assignments = rosterAssignments(roster.id).filter((row) => row.status !== 'replaced' && row.id !== excludeAssignmentId)
  const load = {}
  for (const row of assignments) load[row.staffId] = (load[row.staffId] ?? 0) + 1

  return rosterStaffPool(roster.societyId)
    .map((member) => {
      const reasons = []
      if (!member.isActive) reasons.push('inactive')
      if (isOnLeave(leaves, member.userId, date)) reasons.push('on_leave')
      if (skillId && !member.skillIds.includes(skillId)) reasons.push('missing_skill')
      if (blockId && member.zoneIds.length && !member.zoneIds.includes(blockId)) reasons.push('outside_zone')
      const clash = assignments.some((row) => {
        if (row.staffId !== member.userId) return false
        const other = shifts.get(row.shiftId)
        if (!other) return false
        const interval = shiftInterval(row.date, other)
        return interval[0] < slot[1] && slot[0] < interval[1]
      })
      if (clash) reasons.push('double_booked')
      if (assignments.some((row) => row.staffId === member.userId && row.date === date)) reasons.push('already_on_duty')
      return { staff: userSummary(member.userId), eligible: reasons.length === 0, reasons, assignmentsInRoster: load[member.userId] ?? 0 }
    })
    .sort((a, b) => Number(b.eligible) - Number(a.eligible) || a.assignmentsInRoster - b.assignmentsInRoster)
}

export const router = createRouter()

router.get(
  '/my-duties',
  authorize('roster.view.own'),
  handle((req, res) => {
    const from = req.query.from ?? societyToday(req.user.societyId)
    const to = req.query.to ?? addDays(from, 13)
    const supervisor = userSummary(supervisorOfStaff(req.user.id), req.user)
    const duties = publishedAssignments(req.user.societyId, { from, to, staffId: req.user.id })
      .sort((a, b) => a.date.localeCompare(b.date))
      .map((row) => ({ ...presentAssignment(row, req.user), supervisor }))
    sendData(res, duties)
  }),
)

router.get(
  '/on-duty',
  authorize('roster.view.all'),
  handle((req, res) => {
    const date = req.query.date ?? societyToday(req.user.societyId)
    const duties = publishedAssignments(req.user.societyId, { from: date, to: date })
    const attendance = filter('attendance', (row) => row.societyId === req.user.societyId && row.date === date)
    sendData(
      res,
      duties.map((row) => ({
        ...presentAssignment(row, req.user),
        attendance: attendance.find((entry) => entry.staffId === row.staffId) ?? null,
      })),
    )
  }),
)

router.post(
  '/generate',
  authorize('roster.generate'),
  handle((req, res) => {
    const input = validate(req.body, {
      name: { type: 'string', required: true, max: 120 },
      periodStart: { type: 'date', required: true },
      periodEnd: { type: 'date', required: true },
      requirements: { type: 'array', required: true, min: 1, max: 50, of: REQUIREMENT_RULE },
      staffIds: { type: 'array', of: { type: 'id', ref: 'users' }, unique: true },
      lookbackDays: { type: 'integer', min: 0, max: 60, default: 14 },
    })
    if (input.periodEnd < input.periodStart) throw fieldError('periodEnd', 'must be on or after periodStart')
    if (daysInclusive(input.periodStart, input.periodEnd) > MAX_PERIOD_DAYS) throw fieldError('periodEnd', `period cannot exceed ${MAX_PERIOD_DAYS} days`)

    const societyId = req.user.societyId
    const requirements = input.requirements.map((row) => ({ id: newId(), blockId: null, skillId: null, days: [], ...row }))
    const staff = rosterStaffPool(societyId, input.staffIds ?? null)
    const minRestMinutes = societySettings(societyId).minRestHours * 60
    const { assignments } = generateRoster({
      periodStart: input.periodStart,
      periodEnd: input.periodEnd,
      requirements,
      staff,
      shifts: societyShifts(societyId),
      leaves: approvedLeaves(societyId, input.periodStart, input.periodEnd),
      priorWorkload: priorWorkload(societyId, input.periodStart, input.lookbackDays),
      minRestMinutes,
    })

    const stamp = nowIso()
    const roster = {
      id: newId(),
      societyId,
      name: input.name,
      periodStart: input.periodStart,
      periodEnd: input.periodEnd,
      status: 'draft',
      requirements,
      staffIds: input.staffIds ?? null,
      lookbackDays: input.lookbackDays,
      publishedVersion: 0,
      warnings: [],
      generatedAt: stamp,
      generatedBy: req.user.id,
      publishedAt: null,
      publishedBy: null,
      createdAt: stamp,
      updatedAt: stamp,
      createdBy: req.user.id,
    }
    insert('rosters', roster)
    for (const assignment of assignments) {
      insert('roster-assignments', { id: newId(), societyId, rosterId: roster.id, ...assignment, status: 'scheduled', manual: false, overrideReason: null, replacedById: null, replacementForId: null, createdAt: stamp, updatedAt: stamp })
    }
    recomputeRosterWarnings(roster)
    audit(req.user, 'roster.generated', 'roster', roster.id, { metadata: { assignments: assignments.length, period: [roster.periodStart, roster.periodEnd] } })
    save()
    sendData(res, rosterDef.present({ ...roster }, req.user, { detail: true }), 201)
  }),
)

router.post(
  '/:id/validate',
  authorize('roster.generate'),
  handle((req, res) => {
    const roster = load(req)
    recomputeRosterWarnings(roster)
    save()
    sendData(res, { warnings: roster.warnings, canPublish: !hasBlockingErrors(roster.warnings) })
  }),
)

router.get(
  '/:id/candidates',
  authorize('roster.generate'),
  handle((req, res) => {
    const roster = load(req)
    const { date, shiftId, skillId, blockId, assignmentId } = req.query
    if (!date || !shiftId) throw badRequest('date and shiftId are required')
    sendData(res, rankCandidates(roster, { date, shiftId, skillId, blockId, excludeAssignmentId: assignmentId ?? null }))
  }),
)

const ASSIGNMENT_SCHEMA = {
  staffId: { type: 'id', required: true, ref: 'users' },
  date: { type: 'date', required: true },
  shiftId: { type: 'id', required: true, ref: 'shifts' },
  blockId: { type: 'id', ref: 'blocks' },
  skillId: { type: 'id', ref: 'skills' },
  overrideReason: { type: 'string', required: true, min: 3, max: 500 },
}

router.post(
  '/:id/assignments',
  authorize('roster.generate'),
  handle((req, res) => {
    const roster = load(req)
    const input = validate(req.body, ASSIGNMENT_SCHEMA)
    assertInPeriod(roster, input.date)
    const stamp = nowIso()
    const assignment = { id: newId(), societyId: roster.societyId, rosterId: roster.id, staffId: input.staffId, date: input.date, shiftId: input.shiftId, blockId: input.blockId ?? null, skillId: input.skillId ?? null, requirementId: null, status: 'scheduled', manual: true, overrideReason: input.overrideReason, replacedById: null, replacementForId: null, createdAt: stamp, updatedAt: stamp }
    insert('roster-assignments', assignment)
    markChanged(roster, req.user)
    audit(req.user, 'roster.assignment_added', 'roster', roster.id, { reason: input.overrideReason, metadata: { assignmentId: assignment.id } })
    save()
    sendData(res, { assignment: presentAssignment(assignment, req.user), warnings: roster.warnings }, 201)
  }),
)

router.patch(
  '/:id/assignments/:assignmentId',
  authorize('roster.generate'),
  handle((req, res) => {
    const roster = load(req)
    const assignment = loadAssignment(roster, req.params.assignmentId)
    if (assignment.status === 'replaced') throw conflict('Replaced assignments cannot be edited')
    const { overrideReason, ...changes } = validate(req.body, ASSIGNMENT_SCHEMA, { partial: true })
    if (!overrideReason) throw fieldError('overrideReason', 'is required for manual changes')
    if (changes.date) assertInPeriod(roster, changes.date)
    const before = { ...assignment }
    Object.assign(assignment, changes, { manual: true, overrideReason, status: 'scheduled', updatedAt: nowIso() })
    markChanged(roster, req.user)
    audit(req.user, 'roster.assignment_changed', 'roster', roster.id, {
      reason: overrideReason,
      metadata: { assignmentId: assignment.id, before: { staffId: before.staffId, date: before.date, shiftId: before.shiftId } },
    })
    save()
    sendData(res, { assignment: presentAssignment(assignment, req.user), warnings: roster.warnings })
  }),
)

router.delete(
  '/:id/assignments/:assignmentId',
  authorize('roster.generate'),
  handle((req, res) => {
    const roster = load(req)
    const assignment = loadAssignment(roster, req.params.assignmentId)
    const reason = req.body?.reason ?? req.query.reason
    if (!reason) throw fieldError('reason', 'is required to remove an assignment')
    removeWhere('roster-assignments', (row) => row.id === assignment.id)
    markChanged(roster, req.user)
    audit(req.user, 'roster.assignment_removed', 'roster', roster.id, { reason, metadata: { assignmentId: assignment.id, staffId: assignment.staffId, date: assignment.date } })
    save()
    sendEmpty(res)
  }),
)

router.post(
  '/:id/assignments/:assignmentId/replace',
  authorize('roster.generate'),
  handle((req, res) => {
    const roster = load(req)
    const original = loadAssignment(roster, req.params.assignmentId)
    if (original.status === 'replaced') throw conflict('Assignment has already been replaced')
    const input = validate(req.body, {
      replacementStaffId: { type: 'id', required: true, ref: 'users' },
      reason: { type: 'string', required: true, min: 3, max: 500 },
    })
    if (input.replacementStaffId === original.staffId) throw fieldError('replacementStaffId', 'must be a different staff member')
    const stamp = nowIso()
    const replacement = { ...original, id: newId(), staffId: input.replacementStaffId, status: 'scheduled', manual: true, overrideReason: input.reason, replacedById: null, replacementForId: original.id, createdAt: stamp, updatedAt: stamp }
    insert('roster-assignments', replacement)
    Object.assign(original, { status: 'replaced', replacedById: replacement.id, updatedAt: stamp })
    markChanged(roster, req.user)
    audit(req.user, 'roster.assignment_replaced', 'roster', roster.id, { reason: input.reason, metadata: { from: original.staffId, to: input.replacementStaffId, date: original.date } })
    save()
    sendData(res, { assignment: presentAssignment(replacement, req.user), warnings: roster.warnings }, 201)
  }),
)

router.post(
  '/:id/publish',
  authorize('roster.publish'),
  handle((req, res) => {
    const roster = load(req)
    if (roster.status === 'published') throw conflict('Roster has no unpublished changes')
    const warnings = recomputeRosterWarnings(roster)
    if (hasBlockingErrors(warnings)) {
      save()
      throw conflict('Resolve blocking conflicts before publishing', warnings.filter((row) => row.severity === 'error'))
    }
    const { note } = validate(req.body, { note: { type: 'string', max: 500 } })

    const stamp = nowIso()
    const version = roster.publishedVersion + 1
    const snapshot = rosterAssignments(roster.id)
      .filter((row) => row.status !== 'replaced')
      .map(({ id, staffId, date, shiftId, blockId, skillId, status }) => ({ id, staffId, date, shiftId, blockId, skillId, status }))
    const previous = filter('roster-versions', (row) => row.rosterId === roster.id).sort((a, b) => b.version - a.version)[0]

    insert('roster-versions', { id: newId(), societyId: roster.societyId, rosterId: roster.id, version, note: note ?? null, assignments: snapshot, publishedAt: stamp, publishedBy: req.user.id })
    Object.assign(roster, { status: 'published', publishedVersion: version, publishedAt: stamp, publishedBy: req.user.id, updatedAt: stamp })

    // Notify everyone whose duties appeared, disappeared or changed.
    const key = (row) => `${row.staffId}|${row.date}|${row.shiftId}|${row.blockId ?? ''}`
    const before = new Set((previous?.assignments ?? []).map(key))
    const after = new Set(snapshot.map(key))
    const affected = new Set([
      ...snapshot.filter((row) => !before.has(key(row))).map((row) => row.staffId),
      ...(previous?.assignments ?? []).filter((row) => !after.has(key(row))).map((row) => row.staffId),
    ])
    notify([...affected], {
      societyId: roster.societyId,
      type: previous ? 'roster.changed' : 'roster.published',
      params: { name: roster.name, periodStart: roster.periodStart, periodEnd: roster.periodEnd, version },
      entityType: 'roster',
      entityId: roster.id,
      priority: 'important',
      actorId: req.user.id,
    })
    audit(req.user, 'roster.published', 'roster', roster.id, { metadata: { version, affectedStaff: affected.size } })
    save()
    sendData(res, rosterDef.present({ ...roster }, req.user, { detail: true }))
  }),
)

router.get(
  '/:id/versions',
  authorize('roster.view.all'),
  handle((req, res) => {
    const roster = load(req)
    const versions = filter('roster-versions', (row) => row.rosterId === roster.id)
      .sort((a, b) => b.version - a.version)
      .map(({ assignments, ...row }) => ({ ...row, assignmentCount: assignments.length, publishedBy: userSummary(row.publishedBy, req.user) }))
    sendData(res, versions)
  }),
)

router.get(
  '/:id/versions/:version',
  authorize('roster.view.all'),
  handle((req, res) => {
    const roster = load(req)
    const version = filter('roster-versions', (row) => row.rosterId === roster.id && row.version === Number(req.params.version))[0]
    if (!version) throw notFound('Version not found')
    sendData(res, { ...version, assignments: version.assignments.map((row) => presentAssignment(row, req.user)) })
  }),
)

router.delete(
  '/:id',
  authorize('roster.generate'),
  handle((req, res) => {
    const roster = load(req)
    if (roster.publishedVersion > 0) throw conflict('Published rosters are kept for history and cannot be deleted')
    removeWhere('roster-assignments', (row) => row.rosterId === roster.id)
    removeWhere('rosters', (row) => row.id === roster.id)
    audit(req.user, 'roster.deleted', 'roster', roster.id)
    save()
    sendEmpty(res)
  }),
)

registerCrud(router, rosterDef)

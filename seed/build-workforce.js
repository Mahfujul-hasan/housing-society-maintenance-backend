import { addDays, dayOfWeek, localToIso, timeToMinutes } from '../src/core/time.js'
import { generateRoster, isOnLeave, validateRoster } from '../src/domain/roster-engine.js'

const MINUTE = 60_000

function staffPool(ctx) {
  const users = new Map(ctx.db.users.map((user) => [user.id, user]))
  return ctx.db['staff-profiles']
    .filter((profile) => ['staff', 'security'].includes(users.get(profile.userId)?.role))
    .map((profile) => ({
      userId: profile.userId,
      isActive: profile.isActive,
      skillIds: profile.skillIds,
      zoneIds: profile.zoneIds,
      shiftEligibilityIds: profile.shiftEligibilityIds,
      weeklyOffDay: profile.weeklyOffDay,
    }))
}

function requirements(ctx) {
  const { shift, skill, block, id } = { ...ctx.ref, id: ctx.id }
  const requirement = (shiftCode, skillCode, headcount, blockLetter = null) => ({
    id: id(),
    shiftId: shift[shiftCode],
    blockId: blockLetter ? block[blockLetter] : null,
    skillId: skill[skillCode],
    headcount,
    days: [],
  })
  return [
    requirement('morning', 'cleaning', 1, 'A'),
    requirement('morning', 'cleaning', 1, 'C'),
    requirement('morning', 'cleaning', 1, 'D'),
    requirement('morning', 'cleaning', 1, 'F'),
    requirement('morning', 'electrical', 1),
    requirement('evening', 'electrical', 1),
    requirement('morning', 'plumbing', 1),
    requirement('evening', 'plumbing', 1),
    requirement('general', 'drainage', 1),
    requirement('general', 'gardening', 1),
    requirement('general', 'general_maintenance', 1),
    requirement('morning', 'general_maintenance', 1),
    requirement('morning', 'security_patrol', 1),
    requirement('evening', 'security_patrol', 1),
    requirement('night', 'security_patrol', 1),
  ]
}

function buildLeaves(ctx, weekStart) {
  const { rng } = ctx
  const staff = ctx.ref.staffByDepartment
  const admin = ctx.ref.users.admin
  const supervisorOf = (userId) => ctx.db['staff-profiles'].find((row) => row.userId === userId)?.supervisorId ?? null
  const leaves = []

  const leave = (user, type, startOffset, days, status, reason, extra = {}) => {
    const startDate = addDays(weekStart, startOffset)
    const endDate = addDays(startDate, days - 1)
    const createdMs = Math.min(Date.parse(`${startDate}T03:00:00Z`) - rng.int(2, 6) * 86_400_000, ctx.now - 6 * 3_600_000)
    const decidedAt = ctx.iso(ctx.clamp(createdMs + rng.int(4, 30) * 3_600_000))
    const supervisorId = supervisorOf(user.id)
    const record = ctx.add('leave-requests', {
      id: ctx.id(),
      societyId: ctx.ref.societyId,
      referenceNo: null,
      staffId: user.id,
      type,
      startDate,
      endDate,
      reason,
      attachments: [],
      status,
      recommendation: ['recommended', 'approved', 'rejected'].includes(status) && supervisorId
        ? { decision: status === 'rejected' ? 'not_recommend' : 'recommend', note: null, by: supervisorId, at: decidedAt }
        : null,
      decision: ['approved', 'rejected'].includes(status)
        ? { result: status, note: extra.note ?? null, by: admin.id, at: decidedAt }
        : null,
      comments: extra.comments ?? [],
      createdAt: ctx.iso(createdMs),
      updatedAt: decidedAt,
      createdBy: user.id,
    })
    if (['approved', 'rejected'].includes(status)) {
      ctx.audit(admin, `leave.${status}`, 'leave_request', record.id, decidedAt, { reason: extra.note ?? null })
      ctx.notify(user.id, `leave.${status}`, { params: { startDate, endDate }, entityType: 'leave_request', entityId: record.id, at: decidedAt })
    }
    leaves.push(record)
    return record
  }

  leave(staff.cleaning[1], 'sick', -6, 2, 'approved', 'Fever and doctor advised rest')
  leave(staff.gardening[0], 'sick', -12, 2, 'approved', 'Back pain')
  leave(staff.plumbing[2], 'casual', 3, 2, 'approved', 'Child’s school admission')
  leave(staff.security[1], 'annual', 8, 2, 'approved', 'Visiting family in Rajshahi')
  leave(ctx.ref.users.staff, 'casual', 10, 2, 'pending', 'Family wedding in Cumilla')
  leave(staff.cleaning[3], 'casual', 12, 1, 'recommended', 'Bank work')
  leave(staff.drainage[1], 'emergency', 9, 1, 'clarification_requested', 'Personal emergency', {
    comments: [{ at: ctx.minutesAgo(300), by: ctx.ref.team.drainage.supervisorId, kind: 'clarification_request', note: 'Please confirm whether you need the full day or half day.' }],
  })
  leave(staff.civil[1], 'annual', 4, 2, 'rejected', 'Village visit', { note: 'Drain-cleaning drive this week needs full civil coverage. Please pick another date.' })
  leave(staff.electrical[2], 'casual', 1, 1, 'rejected', 'Personal work', { note: 'Two electricians are already off that day.' })
  leave(staff.plumbing[0], 'casual', 11, 1, 'cancelled', 'Appointment moved')
  leave(staff.security[2], 'annual', 15, 3, 'pending', 'Eid holiday travel')
  return leaves
}

/**
 * Put `staffId` on duty on `date` by swapping out whoever the rotation picked for a position
 * they can also fill. The rotation is fair rather than scripted, so on most days it leaves the
 * demo accounts off today — and today is exactly what the staff dashboard's check-in card and
 * the first row of "My duties" show. Swapping keeps coverage, headcount and the engine's own
 * eligibility rules intact; the person swapped out simply works one shift less that week.
 */
function ensureDuty(assignments, pool, staffId, date, dow) {
  if (assignments.some((row) => row.staffId === staffId && row.date === date)) return
  const member = pool.find((entry) => entry.userId === staffId)
  if (!member || !member.isActive || member.weeklyOffDay === dow) return
  const counts = {}
  for (const row of assignments) counts[row.staffId] = (counts[row.staffId] ?? 0) + 1
  const swap = assignments
    .filter(
      (row) =>
        row.date === date &&
        (!row.skillId || member.skillIds?.includes(row.skillId)) &&
        (!row.blockId || !member.zoneIds?.length || member.zoneIds.includes(row.blockId)) &&
        (!member.shiftEligibilityIds?.length || member.shiftEligibilityIds.includes(row.shiftId)),
    )
    // Take the row from whoever is carrying the most shifts, so the swap also evens the week out.
    .sort((a, b) => counts[b.staffId] - counts[a.staffId] || a.staffId.localeCompare(b.staffId))[0]
  if (swap) swap.staffId = staffId
}

function buildRoster(ctx, { name, start, status, pool, reqs, leaves, history, ensure = [] }) {
  const end = addDays(start, 6)
  const shifts = ctx.db.shifts
  const approved = leaves.filter((row) => row.status === 'approved').map((row) => ({ staffId: row.staffId, startDate: row.startDate, endDate: row.endDate }))
  const priorWorkload = {}
  for (const row of history.filter((entry) => entry.date >= addDays(start, -14) && entry.date < start)) {
    priorWorkload[row.staffId] = (priorWorkload[row.staffId] ?? 0) + 1
  }
  const { assignments } = generateRoster({ periodStart: start, periodEnd: end, requirements: reqs, staff: pool, shifts, leaves: approved, priorWorkload })
  for (const { staffId, date } of ensure) ensureDuty(assignments, pool, staffId, date, dayOfWeek(date))

  const admin = ctx.ref.users.admin
  const generatedMs = status === 'draft' ? ctx.now - 3 * 3_600_000 : Date.parse(`${addDays(start, -3)}T06:00:00Z`)
  const generatedAt = ctx.iso(generatedMs)
  const roster = ctx.add('rosters', {
    id: ctx.id(), societyId: ctx.ref.societyId, name, periodStart: start, periodEnd: end, status,
    requirements: reqs, staffIds: null, lookbackDays: 14, publishedVersion: 0, warnings: [],
    generatedAt, generatedBy: admin.id, publishedAt: null, publishedBy: null,
    createdAt: generatedAt, updatedAt: generatedAt, createdBy: admin.id,
  })
  const rows = assignments.map((assignment) => ctx.add('roster-assignments', {
    id: ctx.id(), societyId: ctx.ref.societyId, rosterId: roster.id, ...assignment, status: 'scheduled',
    manual: false, overrideReason: null, replacedById: null, replacementForId: null, createdAt: generatedAt, updatedAt: generatedAt,
  }))
  roster.warnings = validateRoster({ assignments: rows, staff: pool, shifts, leaves: approved, requirements: reqs, periodStart: start, periodEnd: end })
  ctx.audit(admin, 'roster.generated', 'roster', roster.id, generatedAt, { metadata: { assignments: rows.length } })

  if (status === 'published') {
    const publishedAt = ctx.iso(generatedMs + 5 * 3_600_000)
    ctx.add('roster-versions', {
      id: ctx.id(), societyId: ctx.ref.societyId, rosterId: roster.id, version: 1, note: null,
      assignments: rows.map(({ id, staffId, date, shiftId, blockId, skillId, status: rowStatus }) => ({ id, staffId, date, shiftId, blockId, skillId, status: rowStatus })),
      publishedAt, publishedBy: admin.id,
    })
    Object.assign(roster, { publishedVersion: 1, publishedAt, publishedBy: admin.id, updatedAt: publishedAt })
    ctx.audit(admin, 'roster.published', 'roster', roster.id, publishedAt, { metadata: { version: 1 } })
    for (const staffId of new Set(rows.map((row) => row.staffId))) {
      ctx.notify(staffId, 'roster.published', { params: { name, periodStart: start, periodEnd: end, version: 1 }, entityType: 'roster', entityId: roster.id, at: publishedAt, priority: 'important' })
    }
  }
  return rows
}

function buildAttendance(ctx, assignments, leaves) {
  const { rng } = ctx
  const shiftById = new Map(ctx.db.shifts.map((row) => [row.id, row]))
  const demoStaffId = ctx.ref.users.staff.id

  for (const assignment of assignments) {
    if (assignment.date > ctx.today) continue
    const shift = shiftById.get(assignment.shiftId)
    const startMs = Date.parse(localToIso(assignment.date, shift.startTime, ctx.offset))
    const crosses = timeToMinutes(shift.endTime) <= timeToMinutes(shift.startTime)
    const endMs = Date.parse(localToIso(crosses ? addDays(assignment.date, 1) : assignment.date, shift.endTime, ctx.offset))
    if (startMs + 15 * MINUTE > ctx.now) continue
    if (assignment.date === ctx.today && assignment.staffId === demoStaffId) continue

    const status = rng.weighted([['present', 86], ['late', 9], ['absent', 5]])
    const checkInMs = status === 'absent' ? null : startMs + (status === 'late' ? rng.int(12, 45) : rng.int(-12, 8)) * MINUTE
    const finished = endMs + 30 * MINUTE < ctx.now
    const checkOutMs = status === 'absent' || !finished ? null : endMs + rng.int(-5, 35) * MINUTE
    const overtime = checkOutMs ? Math.round((checkOutMs - endMs) / MINUTE) : 0
    ctx.add('attendance', {
      id: ctx.id(), societyId: ctx.ref.societyId, staffId: assignment.staffId, date: assignment.date, shiftId: assignment.shiftId,
      assignmentId: assignment.id, checkInAt: checkInMs ? ctx.iso(checkInMs) : null, checkOutAt: checkOutMs ? ctx.iso(checkOutMs) : null,
      method: status === 'absent' ? 'supervisor' : 'web', status, lateMinutes: status === 'late' ? Math.round((checkInMs - startMs) / MINUTE) : 0,
      overtimeMinutes: overtime > 15 ? overtime : 0, note: status === 'absent' ? 'Did not report for duty' : null, corrections: [],
      createdAt: ctx.iso(checkInMs ?? endMs), updatedAt: ctx.iso(checkOutMs ?? checkInMs ?? endMs), createdBy: assignment.staffId,
    })
  }

  for (const leave of leaves.filter((row) => row.status === 'approved' && row.startDate < ctx.today)) {
    for (let date = leave.startDate; date <= leave.endDate && date < ctx.today; date = addDays(date, 1)) {
      ctx.add('attendance', {
        id: ctx.id(), societyId: ctx.ref.societyId, staffId: leave.staffId, date, shiftId: null, assignmentId: null,
        checkInAt: null, checkOutAt: null, method: 'supervisor', status: 'leave', lateMinutes: 0, overtimeMinutes: 0,
        note: `Approved leave ${leave.id.slice(0, 8)}`, corrections: [], createdAt: `${date}T03:00:00.000Z`, updatedAt: `${date}T03:00:00.000Z`, createdBy: null,
      })
    }
  }

  // One corrected record to demonstrate correction history.
  const late = ctx.db.attendance.find((row) => row.status === 'late')
  if (late) {
    const supervisorId = ctx.db['staff-profiles'].find((row) => row.userId === late.staffId)?.supervisorId
    late.corrections.push({ at: ctx.iso(Date.parse(late.createdAt) + 4 * 3_600_000), by: supervisorId, reason: 'Gate register shows on-time arrival; web check-in failed', before: { status: 'late', lateMinutes: late.lateMinutes } })
    Object.assign(late, { status: 'present', lateMinutes: 0 })
    ctx.audit(ctx.db.users.find((user) => user.id === supervisorId), 'attendance.corrected', 'attendance', late.id, late.corrections[0].at, { reason: late.corrections[0].reason })
  }
}

export function buildWorkforce(ctx) {
  const dow = dayOfWeek(ctx.today)
  const weekStart = addDays(ctx.today, -((dow - 6 + 7) % 7)) // weeks run Saturday → Friday
  ctx.ref.weekStart = weekStart

  const leaves = buildLeaves(ctx, weekStart)
  const pool = staffPool(ctx)
  // Both demo accounts open their own duty page, so both are on today's roster.
  const onDutyToday = [ctx.ref.users.staff.id, ctx.ref.users.security.id].map((staffId) => ({ staffId, date: ctx.today }))
  const reqs = requirements(ctx)
  const history = []

  const previous = buildRoster(ctx, { name: `Week of ${addDays(weekStart, -7)}`, start: addDays(weekStart, -7), status: 'published', pool, reqs: reqs.map((row) => ({ ...row, id: ctx.id() })), leaves, history })
  history.push(...previous)
  const current = buildRoster(ctx, { name: `Week of ${weekStart}`, start: weekStart, status: 'published', pool, reqs: reqs.map((row) => ({ ...row, id: ctx.id() })), leaves, history, ensure: onDutyToday })
  history.push(...current)
  // "My duties" looks 14 days ahead and only reads published versions, so the next week is
  // published too: with just this week published, a staff member opening the page late in the
  // week sees one or two rows and then a fortnight of "Off".
  const next = buildRoster(ctx, { name: `Week of ${addDays(weekStart, 7)}`, start: addDays(weekStart, 7), status: 'published', pool, reqs: reqs.map((row) => ({ ...row, id: ctx.id() })), leaves, history })
  history.push(...next)
  // The week after that stays a draft, so the roster builder still has something to publish.
  buildRoster(ctx, { name: `Week of ${addDays(weekStart, 14)}`, start: addDays(weekStart, 14), status: 'draft', pool, reqs: reqs.map((row) => ({ ...row, id: ctx.id() })), leaves, history })

  buildAttendance(ctx, [...previous, ...current], leaves)

  ctx.ref.onLeave = (staffId, date) =>
    isOnLeave(leaves.filter((row) => row.status === 'approved'), staffId, date)
}

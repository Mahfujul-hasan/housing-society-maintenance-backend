import { filter, findById, table } from '../core/db.js'
import { addDays, dateRangesOverlap } from '../core/time.js'
import { WORKFORCE_ROLES } from '../auth/permissions.js'
import { validateRoster } from './roster-engine.js'
import { societySettings } from './society.js'

/** Engine-ready view of rosterable staff. Supervisors join only when named explicitly. */
export function rosterStaffPool(societyId, staffIds = null) {
  return filter('staff-profiles', (profile) => profile.societyId === societyId && !profile.deletedAt)
    .map((profile) => ({ profile, user: findById('users', profile.userId) }))
    .filter(({ user }) => user && WORKFORCE_ROLES.includes(user.role))
    .filter(({ user }) => (staffIds ? staffIds.includes(user.id) : user.role !== 'supervisor'))
    .map(({ profile, user }) => ({
      userId: user.id,
      isActive: Boolean(profile.isActive) && user.status === 'active',
      skillIds: profile.skillIds ?? [],
      zoneIds: profile.zoneIds ?? [],
      shiftEligibilityIds: profile.shiftEligibilityIds ?? [],
      weeklyOffDay: profile.weeklyOffDay ?? null,
    }))
}

export function approvedLeaves(societyId, from, to) {
  return filter(
    'leave-requests',
    (leave) =>
      leave.societyId === societyId &&
      leave.status === 'approved' &&
      dateRangesOverlap(leave.startDate, leave.endDate, from, to),
  ).map((leave) => ({ staffId: leave.staffId, startDate: leave.startDate, endDate: leave.endDate }))
}

export function societyShifts(societyId) {
  return filter('shifts', (shift) => shift.societyId === societyId && !shift.deletedAt)
}

/** Latest published snapshot per roster — the only duties staff treat as confirmed. */
export function publishedAssignments(societyId, { from, to, staffId = null } = {}) {
  const latest = new Map()
  for (const version of table('roster-versions')) {
    if (version.societyId !== societyId) continue
    const current = latest.get(version.rosterId)
    if (!current || version.version > current.version) latest.set(version.rosterId, version)
  }
  return [...latest.values()].flatMap((version) =>
    version.assignments
      .filter(
        (assignment) =>
          assignment.status !== 'replaced' &&
          (!from || assignment.date >= from) &&
          (!to || assignment.date <= to) &&
          (!staffId || assignment.staffId === staffId),
      )
      .map((assignment) => ({ ...assignment, rosterId: version.rosterId, version: version.version })),
  )
}

export function priorWorkload(societyId, beforeDate, lookbackDays) {
  const counts = {}
  for (const assignment of publishedAssignments(societyId, { from: addDays(beforeDate, -lookbackDays), to: addDays(beforeDate, -1) })) {
    counts[assignment.staffId] = (counts[assignment.staffId] ?? 0) + 1
  }
  return counts
}

export const rosterAssignments = (rosterId) => filter('roster-assignments', (row) => row.rosterId === rosterId)

export function recomputeRosterWarnings(roster) {
  const staffIds = [...new Set(rosterAssignments(roster.id).map((row) => row.staffId))]
  const pool = rosterStaffPool(roster.societyId, [...new Set([...rosterStaffPool(roster.societyId).map((m) => m.userId), ...staffIds])])
  roster.warnings = validateRoster({
    assignments: rosterAssignments(roster.id),
    staff: pool,
    shifts: societyShifts(roster.societyId),
    leaves: approvedLeaves(roster.societyId, roster.periodStart, roster.periodEnd),
    requirements: roster.requirements,
    periodStart: roster.periodStart,
    periodEnd: roster.periodEnd,
    minRestMinutes: societySettings(roster.societyId).minRestHours * 60,
  })
  return roster.warnings
}

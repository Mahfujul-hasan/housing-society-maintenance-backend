/**
 * Transparent, rules-based duty rotation (doc §8.3). Pure functions — no DB
 * access — so the seed script and the API share exactly the same logic.
 *
 * staff:        [{ userId, isActive, skillIds, zoneIds, shiftEligibilityIds, weeklyOffDay }]
 * shifts:       [{ id, startTime, endTime, days }]
 * requirements: [{ id, shiftId, blockId, skillId, headcount, days }]
 * leaves:       [{ staffId, startDate, endDate }]  (approved only)
 */
import { addDays, dayOfWeek, eachDate, timeToMinutes } from '../core/time.js'

const DAY_MINUTES = 1440

export function shiftInterval(date, shift) {
  const base = Date.parse(`${date}T00:00:00Z`) / 60_000
  const start = timeToMinutes(shift.startTime)
  let end = timeToMinutes(shift.endTime)
  if (end <= start) end += DAY_MINUTES
  return [base + start, base + end]
}

const overlaps = (a, b) => a[0] < b[1] && b[0] < a[1]
const restGap = (a, b) => (a[1] <= b[0] ? b[0] - a[1] : a[0] - b[1])

export const isOnLeave = (leaves, staffId, date) =>
  leaves.some((leave) => leave.staffId === staffId && leave.startDate <= date && date <= leave.endDate)

function isEligible(member, { date, dow, requirement, slot, leaves, intervals, assignedToday, minRestMinutes }) {
  if (!member.isActive || assignedToday.has(member.userId)) return false
  if (member.weeklyOffDay === dow) return false
  if (requirement.skillId && !member.skillIds?.includes(requirement.skillId)) return false
  if (requirement.blockId && member.zoneIds?.length && !member.zoneIds.includes(requirement.blockId)) return false
  if (member.shiftEligibilityIds?.length && !member.shiftEligibilityIds.includes(requirement.shiftId)) return false
  if (isOnLeave(leaves, member.userId, date)) return false
  return (intervals.get(member.userId) ?? []).every(
    (interval) => !overlaps(slot, interval) && restGap(slot, interval) >= minRestMinutes,
  )
}

export function generateRoster({
  periodStart,
  periodEnd,
  requirements,
  staff,
  shifts,
  leaves = [],
  priorWorkload = {},
  minRestMinutes = 480,
}) {
  const shiftById = new Map(shifts.map((shift) => [shift.id, shift]))
  const workload = new Map(staff.map((member) => [member.userId, priorWorkload[member.userId] ?? 0]))
  const intervals = new Map(staff.map((member) => [member.userId, []]))
  const lastRequirement = new Map()
  const assignments = []
  const warnings = []

  // Coverage rule: specialist (skill-bound) positions are filled before general ones.
  const ordered = [...requirements].sort((a, b) => Number(Boolean(b.skillId)) - Number(Boolean(a.skillId)))

  for (const date of eachDate(periodStart, periodEnd)) {
    const dow = dayOfWeek(date)
    const yesterday = addDays(date, -1)
    const assignedToday = new Set()

    for (const requirement of ordered) {
      if (requirement.days?.length && !requirement.days.includes(dow)) continue
      const shift = shiftById.get(requirement.shiftId)
      if (!shift || (shift.days?.length && !shift.days.includes(dow))) continue

      const slot = shiftInterval(date, shift)
      const continuity = (member) => {
        const last = lastRequirement.get(member.userId)
        return last?.date === yesterday && last.requirementKey === requirementKey(requirement) ? 1 : 0
      }

      const candidates = staff
        .filter((member) =>
          isEligible(member, { date, dow, requirement, slot, leaves, intervals, assignedToday, minRestMinutes }),
        )
        .sort((a, b) => {
          const difference = workload.get(a.userId) - workload.get(b.userId)
          // Continuity: keep specialists on multi-day work when it costs little fairness.
          if (requirement.skillId && Math.abs(difference) <= 1) {
            const preference = continuity(b) - continuity(a)
            if (preference !== 0) return preference
          }
          return difference || a.userId.localeCompare(b.userId)
        })

      const chosen = candidates.slice(0, requirement.headcount)
      for (const member of chosen) {
        assignments.push({
          staffId: member.userId,
          date,
          shiftId: requirement.shiftId,
          blockId: requirement.blockId ?? null,
          skillId: requirement.skillId ?? null,
          requirementId: requirement.id ?? null,
        })
        workload.set(member.userId, workload.get(member.userId) + 1)
        intervals.get(member.userId).push(slot)
        assignedToday.add(member.userId)
        lastRequirement.set(member.userId, { date, requirementKey: requirementKey(requirement) })
      }

      if (chosen.length < requirement.headcount) {
        warnings.push({
          type: 'understaffed',
          severity: 'warning',
          date,
          shiftId: requirement.shiftId,
          blockId: requirement.blockId ?? null,
          skillId: requirement.skillId ?? null,
          required: requirement.headcount,
          filled: chosen.length,
          message: `Only ${chosen.length} of ${requirement.headcount} position(s) could be filled`,
        })
      }
    }
  }

  return { assignments, warnings }
}

const requirementKey = (requirement) =>
  `${requirement.shiftId}|${requirement.blockId ?? ''}|${requirement.skillId ?? ''}`

/**
 * Conflict detection for drafts and manual edits. `error` severity blocks
 * publication; `warning` is shown but does not block.
 */
export function validateRoster({ assignments, staff, shifts, leaves = [], requirements = [], periodStart, periodEnd, minRestMinutes = 480 }) {
  const shiftById = new Map(shifts.map((shift) => [shift.id, shift]))
  const staffById = new Map(staff.map((member) => [member.userId, member]))
  const active = assignments.filter((assignment) => assignment.status !== 'replaced')
  const warnings = []

  const byStaff = new Map()
  for (const assignment of active) {
    const member = staffById.get(assignment.staffId)
    const shift = shiftById.get(assignment.shiftId)

    if (!member || !member.isActive) {
      warnings.push({ type: 'inactive_staff', severity: 'error', assignmentIds: [assignment.id], date: assignment.date, staffId: assignment.staffId, message: 'Staff member is inactive or not eligible for rostering' })
    }
    if (isOnLeave(leaves, assignment.staffId, assignment.date)) {
      warnings.push({ type: 'leave_conflict', severity: 'error', assignmentIds: [assignment.id], date: assignment.date, staffId: assignment.staffId, message: 'Staff member is on approved leave' })
    }
    if (assignment.skillId && member && !member.skillIds?.includes(assignment.skillId)) {
      warnings.push({ type: 'skill_missing', severity: 'warning', assignmentIds: [assignment.id], date: assignment.date, staffId: assignment.staffId, message: 'Staff member does not have the required skill' })
    }
    if (shift) {
      const list = byStaff.get(assignment.staffId) ?? []
      list.push({ assignment, slot: shiftInterval(assignment.date, shift) })
      byStaff.set(assignment.staffId, list)
    }
  }

  for (const [staffId, entries] of byStaff) {
    entries.sort((a, b) => a.slot[0] - b.slot[0])
    for (let index = 1; index < entries.length; index += 1) {
      const previous = entries[index - 1]
      const current = entries[index]
      const ids = [previous.assignment.id, current.assignment.id]
      if (overlaps(previous.slot, current.slot)) {
        warnings.push({ type: 'double_booking', severity: 'error', assignmentIds: ids, date: current.assignment.date, staffId, message: 'Overlapping shifts for the same staff member' })
      } else if (restGap(previous.slot, current.slot) < minRestMinutes) {
        warnings.push({ type: 'insufficient_rest', severity: 'warning', assignmentIds: ids, date: current.assignment.date, staffId, message: `Less than ${minRestMinutes / 60}h rest between shifts` })
      }
    }
  }

  if (periodStart && periodEnd) {
    for (const date of eachDate(periodStart, periodEnd)) {
      const dow = dayOfWeek(date)
      for (const requirement of requirements) {
        if (requirement.days?.length && !requirement.days.includes(dow)) continue
        const filled = active.filter(
          (assignment) =>
            assignment.date === date &&
            assignment.shiftId === requirement.shiftId &&
            (assignment.blockId ?? null) === (requirement.blockId ?? null) &&
            (assignment.skillId ?? null) === (requirement.skillId ?? null),
        ).length
        if (filled < requirement.headcount) {
          warnings.push({ type: 'understaffed', severity: 'warning', date, shiftId: requirement.shiftId, blockId: requirement.blockId ?? null, skillId: requirement.skillId ?? null, required: requirement.headcount, filled, message: `Only ${filled} of ${requirement.headcount} position(s) filled` })
        }
      }
    }
  }

  const counts = [...byStaff.values()].map((entries) => entries.length)
  if (counts.length > 1) {
    const max = Math.max(...counts)
    const min = Math.min(...counts)
    const average = counts.reduce((sum, count) => sum + count, 0) / counts.length
    if (max - min > Math.max(2, Math.ceil(average * 0.5))) {
      warnings.push({ type: 'workload_imbalance', severity: 'warning', message: `Assignments per person range from ${min} to ${max}` })
    }
  }

  for (const assignment of active.filter((row) => row.status === 'needs_replacement')) {
    warnings.push({ type: 'needs_replacement', severity: 'warning', assignmentIds: [assignment.id], date: assignment.date, staffId: assignment.staffId, message: 'Assignment needs a replacement' })
  }

  return warnings
}

export const hasBlockingErrors = (warnings) => warnings.some((warning) => warning.severity === 'error')

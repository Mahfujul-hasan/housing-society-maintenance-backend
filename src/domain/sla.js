import { addMinutes, nowIso } from '../core/time.js'
import { slaRule } from './society.js'

const FALLBACK = {
  emergency: { responseMinutes: 10, resolutionMinutes: 120 },
  high: { responseMinutes: 30, resolutionMinutes: 360 },
  medium: { responseMinutes: 240, resolutionMinutes: 1440 },
  low: { responseMinutes: 1440, resolutionMinutes: 4320 },
}

/** Calendar-time targets. Business-hours calculation is a documented future refinement. */
export function computeSlaDue(societyId, priority, fromIso) {
  const rule = slaRule(societyId, priority) ?? FALLBACK[priority] ?? FALLBACK.medium
  return {
    responseDueAt: addMinutes(fromIso, rule.responseMinutes),
    resolutionDueAt: addMinutes(fromIso, rule.resolutionMinutes),
  }
}

const COMPLETE = ['resolved', 'closed', 'rejected']

export function complaintSla(complaint, now = nowIso()) {
  const nowMs = Date.parse(now)
  const responseDue = Date.parse(complaint.responseDueAt)
  const resolutionDue = Date.parse(complaint.resolutionDueAt)

  const response = complaint.firstResponseAt
    ? Date.parse(complaint.firstResponseAt) <= responseDue
      ? 'met'
      : 'breached'
    : nowMs > responseDue
      ? 'breached'
      : 'pending'

  let resolution
  if (COMPLETE.includes(complaint.status)) {
    const doneAt = Date.parse(complaint.resolvedAt ?? complaint.closedAt ?? complaint.updatedAt)
    resolution = doneAt <= resolutionDue ? 'met' : 'breached'
  } else if (nowMs > resolutionDue) {
    resolution = 'breached'
  } else {
    const created = Date.parse(complaint.createdAt)
    const elapsed = (nowMs - created) / Math.max(resolutionDue - created, 1)
    resolution = elapsed >= 0.8 ? 'at_risk' : 'on_track'
  }

  return { response, resolution }
}

export function isComplaintOverdue(complaint, now = nowIso()) {
  return !COMPLETE.includes(complaint.status) && Date.parse(now) > Date.parse(complaint.resolutionDueAt)
}

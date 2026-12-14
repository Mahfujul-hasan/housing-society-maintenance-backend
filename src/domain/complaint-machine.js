import { insert } from '../core/db.js'
import { newId } from '../core/refs.js'
import { nowIso } from '../core/time.js'
import { assertTransition } from '../core/workflow.js'

export const COMPLAINT_STATUSES = [
  'submitted',
  'under_review',
  'need_information',
  'accepted',
  'assigned',
  'in_progress',
  'resolved',
  'closed',
  'rejected',
  'reopened',
]

export const COMPLAINT_TERMINAL = ['closed', 'rejected']
export const PRIORITIES = ['emergency', 'high', 'medium', 'low']

export const COMPLAINT_MACHINE = {
  submitted: ['under_review', 'need_information', 'accepted', 'rejected', 'closed'],
  under_review: ['need_information', 'accepted', 'rejected', 'closed'],
  need_information: ['under_review', 'rejected', 'closed'],
  accepted: ['assigned', 'closed'],
  assigned: ['assigned', 'in_progress', 'resolved'],
  in_progress: ['resolved', 'assigned'],
  resolved: ['closed', 'in_progress'],
  closed: ['reopened'],
  reopened: ['under_review', 'accepted', 'assigned', 'rejected'],
  rejected: [],
}

export function addComplaintEvent(complaint, { type, actorId = null, fromStatus = null, toStatus = null, note = null, visibility = 'public', metadata = null }) {
  insert('complaint-events', {
    id: newId(),
    societyId: complaint.societyId,
    complaintId: complaint.id,
    type,
    fromStatus,
    toStatus,
    actorId,
    note,
    visibility,
    metadata,
    createdAt: nowIso(),
  })
}

/** Applies a validated status change, stamps lifecycle timestamps and records the event. */
export function transitionComplaint(complaint, to, actor, { note = null, visibility = 'public', extra = {} } = {}) {
  assertTransition(COMPLAINT_MACHINE, complaint.status, to, 'complaint')
  const from = complaint.status
  const stamp = nowIso()

  Object.assign(complaint, extra, {
    status: to,
    statusChangedAt: stamp,
    updatedAt: stamp,
    updatedBy: actor.id ?? null,
  })
  if (!complaint.firstResponseAt && actor.id && actor.id !== complaint.reporterId) {
    complaint.firstResponseAt = stamp
  }
  if (to === 'resolved') complaint.resolvedAt = stamp
  if (to === 'closed') complaint.closedAt = stamp

  addComplaintEvent(complaint, { type: 'status_changed', actorId: actor.id ?? null, fromStatus: from, toStatus: to, note, visibility })
  return from
}

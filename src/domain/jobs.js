/**
 * Stand-ins for the BullMQ background jobs of the real backend: preventive
 * task generation, complaint escalation and work-order due/overdue reminders.
 */
import { audit, systemActor } from '../core/audit.js'
import { filter, save, table } from '../core/db.js'
import { notify } from '../core/notify.js'
import { HOUR_MS, MINUTE_MS, nowIso } from '../core/time.js'
import { addComplaintEvent } from './complaint-machine.js'
import { generateDueMaintenance } from './maintenance.js'
import { adminIds, supervisorsForBlock, usersWithRoles } from './recipients.js'
import { societySettings } from './society.js'
import { WORK_ORDER_OPEN } from './work-orders.js'

const ESCALATION_TYPES = { 1: 'complaint.due_soon', 2: 'complaint.escalated', 3: 'complaint.escalated', 4: 'complaint.escalated' }

export function targetEscalationLevel(complaint, settings, now = Date.now()) {
  const created = Date.parse(complaint.createdAt)
  const due = Date.parse(complaint.resolutionDueAt)
  const { reminderAtPercent, supervisorAfterMinutes, adminAfterMinutes, committeeAfterMinutes } = settings.escalation
  const critical = ['emergency', 'high'].includes(complaint.priority)

  if (critical && now > due + committeeAfterMinutes * MINUTE_MS) return 4
  if (now > due + adminAfterMinutes * MINUTE_MS) return 3
  if (now > due + supervisorAfterMinutes * MINUTE_MS) return 2
  if ((now - created) / Math.max(due - created, 1) >= reminderAtPercent / 100) return 1
  return 0
}

export function runEscalation() {
  let changed = 0
  const open = table('complaints').filter((row) => !['resolved', 'closed', 'rejected'].includes(row.status))

  for (const complaint of open) {
    const settings = societySettings(complaint.societyId)
    const level = targetEscalationLevel(complaint, settings)
    if (level <= (complaint.escalationLevel ?? 0)) continue

    complaint.escalationLevel = level
    complaint.escalatedAt = nowIso()
    addComplaintEvent(complaint, { type: 'escalated', visibility: 'internal', metadata: { level } })

    const society = complaint.societyId
    const recipients = {
      1: complaint.assigneeId ? [complaint.assigneeId] : supervisorsForBlock(society, complaint.blockId),
      2: [complaint.supervisorId, ...supervisorsForBlock(society, complaint.blockId)],
      3: adminIds(society),
      4: usersWithRoles(society, ['committee']),
    }[level]

    notify(recipients, {
      societyId: society,
      type: ESCALATION_TYPES[level],
      params: { referenceNo: complaint.referenceNo, level },
      entityType: 'complaint',
      entityId: complaint.id,
      priority: level >= 3 ? 'critical' : 'important',
    })
    if (level >= 3) {
      audit(systemActor(society), 'complaint.escalated', 'complaint', complaint.id, { metadata: { level } })
    }
    changed += 1
  }
  return changed
}

export function runWorkOrderReminders() {
  let changed = 0
  const now = Date.now()
  for (const workOrder of filter('work-orders', (row) => WORK_ORDER_OPEN.includes(row.status) && row.dueAt)) {
    const due = Date.parse(workOrder.dueAt)
    const base = {
      societyId: workOrder.societyId,
      params: { referenceNo: workOrder.referenceNo, title: workOrder.title },
      entityType: 'work_order',
      entityId: workOrder.id,
    }

    if (due < now && !workOrder.overdueNotifiedAt) {
      workOrder.overdueNotifiedAt = nowIso()
      notify([workOrder.assigneeId, workOrder.supervisorId], { ...base, type: 'work_order.overdue', priority: 'important' })
      changed += 1
    } else if (due >= now && due - now <= 2 * HOUR_MS && !workOrder.dueSoonNotifiedAt && workOrder.assigneeId) {
      workOrder.dueSoonNotifiedAt = nowIso()
      notify([workOrder.assigneeId], { ...base, type: 'work_order.due_soon' })
      changed += 1
    }
  }
  return changed
}

export const JOBS = {
  maintenance: () => generateDueMaintenance(systemActor).length,
  escalation: runEscalation,
  'work-order-reminders': runWorkOrderReminders,
}

export function runJobs(names = Object.keys(JOBS)) {
  const result = {}
  for (const name of names) result[name] = JOBS[name]()
  save()
  return result
}

export function startJobs(intervalMs) {
  if (!intervalMs) return () => {}
  const tick = () => {
    try {
      const result = runJobs()
      const total = Object.values(result).reduce((sum, count) => sum + count, 0)
      if (total) console.log('[mock-api] jobs', result)
    } catch (error) {
      console.error('[mock-api] job run failed', error)
    }
  }
  const first = setTimeout(tick, 3_000)
  const timer = setInterval(tick, intervalMs)
  return () => {
    clearTimeout(first)
    clearInterval(timer)
  }
}

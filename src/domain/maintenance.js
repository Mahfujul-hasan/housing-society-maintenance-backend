import { filter, findOne } from '../core/db.js'
import { DAY_MS, nowIso } from '../core/time.js'
import { WORK_ORDER_OPEN, createWorkOrder } from './work-orders.js'

export const FREQUENCY_UNITS = ['day', 'week', 'month']

export function advanceDue(iso, unit, interval) {
  const date = new Date(iso)
  if (unit === 'day') date.setUTCDate(date.getUTCDate() + interval)
  if (unit === 'week') date.setUTCDate(date.getUTCDate() + interval * 7)
  if (unit === 'month') date.setUTCMonth(date.getUTCMonth() + interval)
  return date.toISOString()
}

/** Projected occurrences of a plan inside [fromMs, toMs]. */
export function projectOccurrences(plan, fromMs, toMs, limit = 100) {
  const occurrences = []
  let cursor = plan.nextDueAt
  while (Date.parse(cursor) <= toMs && occurrences.length < limit) {
    if (Date.parse(cursor) >= fromMs) occurrences.push(cursor)
    cursor = advanceDue(cursor, plan.frequencyUnit, plan.frequencyInterval)
  }
  return occurrences
}

export function createTaskForPlan(plan, actor) {
  const dueAt = plan.nextDueAt
  const duplicate = findOne(
    'work-orders',
    (row) => row.maintenancePlanId === plan.id && row.dueAt === dueAt && row.status !== 'cancelled',
  )
  if (duplicate) return null

  const workOrder = createWorkOrder(
    {
      title: plan.name,
      scope: plan.description || `Scheduled maintenance: ${plan.name}`,
      source: 'preventive',
      maintenancePlanId: plan.id,
      locationId: plan.locationId,
      blockId: plan.blockId,
      assetId: plan.assetId,
      priority: plan.priority ?? 'medium',
      teamId: plan.teamId,
      assigneeId: plan.defaultAssigneeId ?? undefined,
      dueAt,
      checklist: plan.checklist,
    },
    actor,
  )

  const stamp = nowIso()
  plan.lastGeneratedAt = stamp
  let next = advanceDue(dueAt, plan.frequencyUnit, plan.frequencyInterval)
  // Missed cycles are not back-filled: jump to the next future occurrence.
  while (Date.parse(next) < Date.now()) next = advanceDue(next, plan.frequencyUnit, plan.frequencyInterval)
  plan.nextDueAt = next
  plan.updatedAt = stamp
  return workOrder
}

/** Generates tasks for every active plan whose next occurrence is within its lead time. */
export function generateDueMaintenance(actorFor) {
  const generated = []
  for (const plan of filter('maintenance-plans', (row) => row.isActive && !row.deletedAt)) {
    const leadMs = (plan.leadDays ?? 0) * DAY_MS
    if (Date.parse(plan.nextDueAt) - leadMs > Date.now()) continue
    const workOrder = createTaskForPlan(plan, actorFor(plan.societyId))
    if (workOrder) generated.push(workOrder)
  }
  return generated
}

export function openPreventiveTasks(planId) {
  return filter('work-orders', (row) => row.maintenancePlanId === planId && WORK_ORDER_OPEN.includes(row.status))
}

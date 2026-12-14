import { authorize } from '../auth/middleware.js'
import { audit, systemActor } from '../core/audit.js'
import { createRouter, getVisible, registerCrud, visibleRows } from '../core/crud.js'
import { filter, save } from '../core/db.js'
import { badRequest, conflict, handle, sendData } from '../core/http.js'
import { summary, userSummary } from '../core/present.js'
import { DAY_MS } from '../core/time.js'
import { PRIORITIES } from '../domain/complaint-machine.js'
import {
  FREQUENCY_UNITS,
  createTaskForPlan,
  generateDueMaintenance,
  openPreventiveTasks,
  projectOccurrences,
} from '../domain/maintenance.js'
import { CHECKLIST_ITEM_RULE, isWorkOrderOverdue } from '../domain/work-orders.js'

export const maintenancePlanDef = {
  name: 'maintenance-plans',
  entity: 'maintenance_plan',
  label: 'Maintenance plan',
  permissions: {
    read: 'maintenance.view',
    create: 'maintenance.manage',
    update: 'maintenance.manage',
    delete: 'maintenance.manage',
  },
  filters: ['assetId', 'locationId', 'blockId', 'teamId', 'frequencyUnit', 'isActive', 'priority'],
  search: ['code', 'name', 'nameBn', 'description'],
  dateField: 'nextDueAt',
  defaultSort: 'nextDueAt',
  unique: ['code'],
  softDelete: true,
  audit: true,
  schema: {
    code: { type: 'string', required: true, max: 30 },
    name: { type: 'string', required: true, max: 150 },
    nameBn: { type: 'string', max: 150 },
    description: 'text',
    assetId: { type: 'id', ref: 'assets' },
    locationId: { type: 'id', ref: 'locations' },
    blockId: { type: 'id', ref: 'blocks' },
    frequencyUnit: { type: 'enum', required: true, values: FREQUENCY_UNITS },
    frequencyInterval: { type: 'integer', required: true, min: 1, max: 365 },
    checklist: { type: 'array', of: CHECKLIST_ITEM_RULE, max: 40, default: [] },
    teamId: { type: 'id', ref: 'teams' },
    defaultAssigneeId: { type: 'id', ref: 'users' },
    leadDays: { type: 'integer', min: 0, max: 30, default: 2 },
    nextDueAt: { type: 'datetime', required: true },
    priority: { type: 'enum', values: PRIORITIES, default: 'medium' },
    escalateAfterHours: { type: 'integer', min: 1, max: 720, default: 24 },
    isActive: { type: 'boolean', default: true },
  },
  defaults: () => ({ lastGeneratedAt: null, lastCompletedAt: null }),
  present: (plan, viewer) => {
    const open = openPreventiveTasks(plan.id)
    const latest = filter('work-orders', (row) => row.maintenancePlanId === plan.id).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0]
    return {
      ...plan,
      asset: summary('assets', plan.assetId),
      location: summary('locations', plan.locationId),
      block: summary('blocks', plan.blockId),
      team: summary('teams', plan.teamId),
      defaultAssignee: userSummary(plan.defaultAssigneeId, viewer),
      openTaskCount: open.length,
      isOverdue: open.some((row) => isWorkOrderOverdue(row)),
      lastTask: latest ? { id: latest.id, referenceNo: latest.referenceNo, status: latest.status, dueAt: latest.dueAt } : null,
    }
  },
}

export const router = createRouter()

router.get(
  '/calendar',
  authorize('maintenance.view'),
  handle((req, res) => {
    const from = Date.parse(req.query.from ?? '')
    const to = Date.parse(req.query.to ?? '')
    if (Number.isNaN(from) || Number.isNaN(to)) throw badRequest('from and to are required (ISO dates)')
    if (to < from || to - from > 93 * DAY_MS) throw badRequest('Range must be between 0 and 93 days')

    const plans = visibleRows(maintenancePlanDef, req.user).filter((plan) => plan.isActive)
    const planIds = new Set(plans.map((plan) => plan.id))
    const tasks = filter(
      'work-orders',
      (row) => planIds.has(row.maintenancePlanId) && row.dueAt && Date.parse(row.dueAt) >= from && Date.parse(row.dueAt) <= to,
    ).map((row) => ({
      kind: 'task',
      planId: row.maintenancePlanId,
      workOrderId: row.id,
      referenceNo: row.referenceNo,
      title: row.title,
      dueAt: row.dueAt,
      status: row.status,
      isOverdue: isWorkOrderOverdue(row),
    }))
    const projected = plans.flatMap((plan) =>
      projectOccurrences(plan, Math.max(from, Date.now()), to).map((dueAt) => ({
        kind: 'scheduled',
        planId: plan.id,
        workOrderId: null,
        referenceNo: null,
        title: plan.name,
        dueAt,
        status: 'scheduled',
        isOverdue: false,
      })),
    )
    const events = [...tasks, ...projected].sort((a, b) => a.dueAt.localeCompare(b.dueAt))
    sendData(res, events)
  }),
)

router.post(
  '/run-due',
  authorize('maintenance.manage', 'job.run'),
  handle((req, res) => {
    const generated = generateDueMaintenance(systemActor).filter((row) => row.societyId === req.user.societyId)
    save()
    sendData(res, { generated: generated.map((row) => ({ id: row.id, referenceNo: row.referenceNo, title: row.title, dueAt: row.dueAt })) })
  }),
)

router.post(
  '/:id/generate',
  authorize('maintenance.manage'),
  handle((req, res) => {
    const plan = getVisible(maintenancePlanDef, req.params.id, req.user)
    if (!plan.isActive) throw conflict('Activate the plan before generating tasks')
    const workOrder = createTaskForPlan(plan, req.user)
    if (!workOrder) throw conflict('A task for the next occurrence already exists')
    audit(req.user, 'maintenance_plan.task_generated', 'maintenance_plan', plan.id, { metadata: { workOrderId: workOrder.id } })
    save()
    sendData(res, { id: workOrder.id, referenceNo: workOrder.referenceNo, dueAt: workOrder.dueAt, nextDueAt: plan.nextDueAt }, 201)
  }),
)

registerCrud(router, maintenancePlanDef)

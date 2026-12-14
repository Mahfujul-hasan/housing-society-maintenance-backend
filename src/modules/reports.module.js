import { authorize } from '../auth/middleware.js'
import { audit } from '../core/audit.js'
import { createRouter, visibleRows } from '../core/crud.js'
import { filter, findById, save } from '../core/db.js'
import { badRequest, handle, sendData } from '../core/http.js'
import { summary, userSummary } from '../core/present.js'
import { DAY_MS, localDate } from '../core/time.js'
import { PRIORITIES } from '../domain/complaint-machine.js'
import { complaintSla, isComplaintOverdue } from '../domain/sla.js'
import { societyOffset } from '../domain/society.js'
import { WORK_ORDER_OPEN, isWorkOrderOverdue } from '../domain/work-orders.js'
import { complaintDef } from './complaints.module.js'
import { workOrderDef } from './work-orders.module.js'

const READ = ['report.view.all', 'report.view.scoped']

function range(query) {
  const to = query.to ? Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(query.to) ? `${query.to}T23:59:59.999Z` : query.to) : Date.now()
  const from = query.from ? Date.parse(query.from) : to - 30 * DAY_MS
  if (Number.isNaN(from) || Number.isNaN(to) || from > to) throw badRequest('Invalid from/to range')
  if (to - from > 366 * DAY_MS) throw badRequest('Range cannot exceed 366 days')
  return { from, to, fromIso: new Date(from).toISOString(), toIso: new Date(to).toISOString() }
}

const inRange = (iso, { from, to }) => Boolean(iso) && Date.parse(iso) >= from && Date.parse(iso) <= to
const average = (values) => (values.length ? Math.round(values.reduce((a, b) => a + b, 0) / values.length) : null)
const minutes = (fromIso, toIso) => Math.round((Date.parse(toIso) - Date.parse(fromIso)) / 60_000)
const percent = (part, total) => (total ? Math.round((part / total) * 1000) / 10 : null)

/** Same payload as JSON or CSV (`?format=csv`). CSV starts with commented metadata rows. */
function respond(req, res, name, { columns, rows, meta }) {
  if (req.query.format !== 'csv') return sendData(res, { meta, columns, rows })
  const escape = (value) => {
    const text = value == null ? '' : typeof value === 'object' ? JSON.stringify(value) : String(value)
    return /[",\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text
  }
  const lines = [
    `# report: ${name}`,
    `# from: ${meta.from}`,
    `# to: ${meta.to}`,
    `# filters: ${JSON.stringify(meta.filters ?? {})}`,
    `# generated: ${new Date().toISOString()}`,
    columns.map((column) => escape(column.key)).join(','),
    ...rows.map((row) => columns.map((column) => escape(row[column.key])).join(',')),
  ]
  audit(req.user, 'report.exported', 'report', name, { metadata: meta })
  save()
  res.setHeader('Content-Type', 'text/csv; charset=utf-8')
  res.setHeader('Content-Disposition', `attachment; filename="${name}-${meta.from.slice(0, 10)}-${meta.to.slice(0, 10)}.csv"`)
  res.send(`﻿${lines.join('\n')}`)
}

const GROUPERS = {
  category: (row) => [row.categoryId, summary('complaint-categories', row.categoryId)?.name],
  priority: (row) => [row.priority, row.priority],
  block: (row) => [row.blockId ?? 'none', summary('blocks', row.blockId)?.name ?? 'Society-wide'],
  status: (row) => [row.status, row.status],
  source: (row) => [row.source, row.source],
}

export const router = createRouter()

router.get(
  '/complaints',
  authorize(READ),
  handle((req, res) => {
    const window = range(req.query)
    const groupBy = req.query.groupBy ?? 'category'
    const offset = societyOffset(req.user.societyId)
    const grouper = groupBy === 'day' ? (row) => [localDate(row.createdAt, offset), localDate(row.createdAt, offset)] : GROUPERS[groupBy]
    if (!grouper) throw badRequest(`groupBy must be one of: ${[...Object.keys(GROUPERS), 'day'].join(', ')}`)

    const complaints = visibleRows(complaintDef, req.user).filter((row) => inRange(row.createdAt, window))
    const groups = new Map()
    for (const row of complaints) {
      const [key, label] = grouper(row)
      if (!groups.has(key)) groups.set(key, { key, label, rows: [] })
      groups.get(key).rows.push(row)
    }
    const rows = [...groups.values()]
      .map(({ key, label, rows: items }) => {
        const finished = items.filter((row) => ['resolved', 'closed'].includes(row.status) && row.closureReason !== 'duplicate')
        return {
          key,
          label,
          total: items.length,
          open: items.filter((row) => !['resolved', 'closed', 'rejected'].includes(row.status)).length,
          overdue: items.filter((row) => isComplaintOverdue(row)).length,
          rejected: items.filter((row) => row.status === 'rejected').length,
          reopened: items.filter((row) => row.reopenCount > 0).length,
          avgFirstResponseMinutes: average(items.filter((row) => row.firstResponseAt).map((row) => minutes(row.createdAt, row.firstResponseAt))),
          avgResolutionMinutes: average(finished.map((row) => minutes(row.createdAt, row.resolvedAt ?? row.closedAt))),
          slaMetPercent: percent(finished.filter((row) => complaintSla(row).resolution === 'met').length, finished.length),
        }
      })
      .sort((a, b) => (groupBy === 'day' ? a.key.localeCompare(b.key) : b.total - a.total))

    respond(req, res, 'complaints', {
      meta: { from: window.fromIso, to: window.toIso, filters: { groupBy }, total: complaints.length, timeBasis: 'calendar' },
      columns: ['key', 'label', 'total', 'open', 'overdue', 'rejected', 'reopened', 'avgFirstResponseMinutes', 'avgResolutionMinutes', 'slaMetPercent'].map((key) => ({ key })),
      rows,
    })
  }),
)

router.get(
  '/sla-performance',
  authorize(READ),
  handle((req, res) => {
    const window = range(req.query)
    const complaints = visibleRows(complaintDef, req.user).filter((row) => inRange(row.createdAt, window) && row.status !== 'rejected' && row.closureReason !== 'duplicate')
    const rows = PRIORITIES.map((priority) => {
      const items = complaints.filter((row) => row.priority === priority)
      const states = items.map((row) => complaintSla(row))
      const responded = states.filter((state) => state.response !== 'pending')
      const resolved = states.filter((state) => ['met', 'breached'].includes(state.resolution) && state.resolution)
      return {
        priority,
        total: items.length,
        responseMet: states.filter((state) => state.response === 'met').length,
        responseCompliancePercent: percent(states.filter((state) => state.response === 'met').length, responded.length),
        resolutionMet: states.filter((state) => state.resolution === 'met').length,
        resolutionBreached: states.filter((state) => state.resolution === 'breached').length,
        resolutionCompliancePercent: percent(states.filter((state) => state.resolution === 'met').length, resolved.length),
      }
    })
    respond(req, res, 'sla-performance', {
      meta: { from: window.fromIso, to: window.toIso, filters: {}, timeBasis: 'calendar', definition: 'Share of eligible complaints meeting the configured response/resolution target.' },
      columns: Object.keys(rows[0]).map((key) => ({ key })),
      rows,
    })
  }),
)

router.get(
  '/repeat-issues',
  authorize(READ),
  handle((req, res) => {
    const window = range(req.query)
    const minCount = Math.max(Number.parseInt(req.query.minCount, 10) || 2, 2)
    const groups = new Map()
    for (const row of visibleRows(complaintDef, req.user).filter((item) => inRange(item.createdAt, window))) {
      const place = row.locationId ?? row.propertyId ?? row.blockId
      if (!place) continue
      const key = `${place}|${row.categoryId}`
      if (!groups.has(key)) groups.set(key, { row, count: 0, lastReportedAt: row.createdAt })
      const group = groups.get(key)
      group.count += 1
      if (row.createdAt > group.lastReportedAt) group.lastReportedAt = row.createdAt
    }
    const rows = [...groups.values()]
      .filter((group) => group.count >= minCount)
      .sort((a, b) => b.count - a.count)
      .map(({ row, count, lastReportedAt }) => ({
        location: summary('locations', row.locationId)?.name ?? summary('properties', row.propertyId, ['unitCode'])?.unitCode ?? summary('blocks', row.blockId)?.name,
        locationId: row.locationId,
        propertyId: row.propertyId,
        blockId: row.blockId,
        category: summary('complaint-categories', row.categoryId)?.name,
        categoryId: row.categoryId,
        count,
        lastReportedAt,
      }))
    respond(req, res, 'repeat-issues', {
      meta: { from: window.fromIso, to: window.toIso, filters: { minCount } },
      columns: ['location', 'category', 'count', 'lastReportedAt', 'locationId', 'propertyId', 'blockId', 'categoryId'].map((key) => ({ key })),
      rows,
    })
  }),
)

router.get(
  '/staff-workload',
  authorize(READ),
  handle((req, res) => {
    const window = range(req.query)
    const orders = visibleRows(workOrderDef, req.user).filter((row) => row.assigneeId && (inRange(row.assignedAt ?? row.createdAt, window) || WORK_ORDER_OPEN.includes(row.status)))
    const staffIds = [...new Set(orders.map((row) => row.assigneeId))]
    const fromDate = window.fromIso.slice(0, 10)
    const toDate = window.toIso.slice(0, 10)
    const rows = staffIds.map((staffId) => {
      const mine = orders.filter((row) => row.assigneeId === staffId)
      const closed = mine.filter((row) => row.status === 'closed' && inRange(row.closedAt, window))
      const attendance = filter('attendance', (row) => row.staffId === staffId && row.date >= fromDate && row.date <= toDate)
      const profile = filter('staff-profiles', (row) => row.userId === staffId)[0]
      return {
        staff: userSummary(staffId, req.user)?.name,
        staffId,
        department: summary('departments', profile?.departmentId)?.name ?? null,
        assigned: mine.length,
        completed: closed.length,
        open: mine.filter((row) => WORK_ORDER_OPEN.includes(row.status)).length,
        overdue: mine.filter((row) => isWorkOrderOverdue(row)).length,
        returnedForRework: mine.reduce((sum, row) => sum + (row.returnCount ?? 0), 0),
        avgCompletionMinutes: average(closed.filter((row) => row.startedAt && row.submittedAt).map((row) => minutes(row.startedAt, row.submittedAt))),
        daysPresent: attendance.filter((row) => ['present', 'late'].includes(row.status)).length,
        daysLate: attendance.filter((row) => row.status === 'late').length,
        daysAbsent: attendance.filter((row) => row.status === 'absent').length,
      }
    }).sort((a, b) => b.assigned - a.assigned)
    respond(req, res, 'staff-workload', {
      meta: { from: window.fromIso, to: window.toIso, filters: {}, note: 'Attendance is context, not a performance score.' },
      columns: ['staff', 'department', 'assigned', 'completed', 'open', 'overdue', 'returnedForRework', 'avgCompletionMinutes', 'daysPresent', 'daysLate', 'daysAbsent', 'staffId'].map((key) => ({ key })),
      rows,
    })
  }),
)

router.get(
  '/maintenance',
  authorize(READ),
  handle((req, res) => {
    const window = range(req.query)
    const tasks = visibleRows(workOrderDef, req.user).filter((row) => row.source === 'preventive' && inRange(row.dueAt, window))
    const groups = new Map()
    for (const task of tasks) {
      if (!groups.has(task.maintenancePlanId)) groups.set(task.maintenancePlanId, [])
      groups.get(task.maintenancePlanId).push(task)
    }
    const rows = [...groups.entries()].map(([planId, items]) => {
      const plan = findById('maintenance-plans', planId)
      const onTime = items.filter((row) => row.status === 'closed' && Date.parse(row.closedAt) <= Date.parse(row.dueAt) + DAY_MS).length
      return {
        plan: plan?.name ?? 'Deleted plan',
        planId,
        due: items.length,
        completed: items.filter((row) => row.status === 'closed').length,
        completedOnTime: onTime,
        overdue: items.filter((row) => isWorkOrderOverdue(row)).length,
        completionPercent: percent(onTime, items.length),
      }
    })
    respond(req, res, 'maintenance', {
      meta: { from: window.fromIso, to: window.toIso, filters: {}, definition: 'Tasks verified complete by due date (+1 day grace) ÷ tasks due in period.' },
      columns: ['plan', 'due', 'completed', 'completedOnTime', 'overdue', 'completionPercent', 'planId'].map((key) => ({ key })),
      rows,
    })
  }),
)

router.get(
  '/work-orders',
  authorize(READ),
  handle((req, res) => {
    const window = range(req.query)
    const orders = visibleRows(workOrderDef, req.user).filter((row) => inRange(row.createdAt, window))
    const verified = orders.flatMap((row) => row.verificationHistory ?? [])
    const rows = ['complaint', 'preventive', 'inspection', 'emergency', 'direct'].map((source) => {
      const items = orders.filter((row) => row.source === source)
      return {
        source,
        created: items.length,
        open: items.filter((row) => WORK_ORDER_OPEN.includes(row.status)).length,
        awaitingVerification: items.filter((row) => row.status === 'submitted').length,
        closed: items.filter((row) => row.status === 'closed').length,
        cancelled: items.filter((row) => row.status === 'cancelled').length,
        overdue: items.filter((row) => isWorkOrderOverdue(row)).length,
      }
    })
    respond(req, res, 'work-orders', {
      meta: {
        from: window.fromIso,
        to: window.toIso,
        filters: {},
        verificationRejectionPercent: percent(verified.filter((row) => row.result === 'returned').length, verified.length),
      },
      columns: Object.keys(rows[0]).map((key) => ({ key })),
      rows,
    })
  }),
)

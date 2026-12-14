import { can, canAny, supervisedStaffIds } from '../auth/context.js'
import { createRouter, visibleRows } from '../core/crud.js'
import { filter, findById } from '../core/db.js'
import { handle, sendData } from '../core/http.js'
import { summary, userSummary } from '../core/present.js'
import { applyFilters } from '../core/query.js'
import { DAY_MS, addDays, eachDate, localDate, nowIso } from '../core/time.js'
import { PRIORITIES } from '../domain/complaint-machine.js'
import { complaintSla, isComplaintOverdue } from '../domain/sla.js'
import { publishedAssignments } from '../domain/rosters.js'
import { getSociety, societyOffset, societyToday } from '../domain/society.js'
import { WORK_ORDER_OPEN, isWorkOrderOverdue } from '../domain/work-orders.js'
import { announcementDef } from './announcements.module.js'
import { attendanceDef } from './attendance.module.js'
import { complaintDef } from './complaints.module.js'
import { INCIDENT_SEVERITIES, incidentDef } from './incidents.module.js'
import { leaveDef } from './leave.module.js'
import { presentAssignment, rosterDef } from './rosters.module.js'
import { emergencyContactDef, patrolRoundDef } from './security.module.js'
import { staffMessageDef } from './staff-messages.module.js'
import { workOrderDef } from './work-orders.module.js'

/**
 * One dashboard for every role: GET /dashboard/summary.
 *
 * - Which sections come back is decided by the caller's permissions (never by role name),
 *   so editing a role's permissions changes its dashboard without a frontend deploy.
 * - What each section counts is decided by record visibility (visibleRows): the same
 *   "complaints" section is society-wide for an admin and zone-only for a supervisor.
 * - Every tile is a deep link. Its count is produced by running the linked list's own
 *   filter engine over the same visible rows, so opening `resource?filters` always
 *   shows exactly `count` records.
 */

const RESIDENT_OPEN = 'submitted,under_review,need_information,accepted,assigned,in_progress,reopened'
const WO_OPEN = WORK_ORDER_OPEN.join(',')

const compactComplaint = (row, viewer) => ({
  id: row.id,
  referenceNo: row.referenceNo,
  title: row.title,
  status: row.status,
  priority: row.priority,
  createdAt: row.createdAt,
  updatedAt: row.updatedAt,
  category: summary('complaint-categories', row.categoryId),
  assignee: userSummary(row.assigneeId, viewer),
  escalationLevel: row.escalationLevel ?? 0,
  isOverdue: isComplaintOverdue(row),
})

const compactWorkOrder = (row, viewer) => ({
  id: row.id,
  referenceNo: row.referenceNo,
  title: row.title,
  status: row.status,
  priority: row.priority,
  dueAt: row.dueAt,
  submittedAt: row.submittedAt ?? null,
  location: summary('locations', row.locationId),
  assignee: userSummary(row.assigneeId, viewer),
  isOverdue: isWorkOrderOverdue(row),
})

const compactIncident = (row) => ({
  id: row.id,
  referenceNo: row.referenceNo,
  title: row.title,
  type: row.type,
  severity: row.severity,
  status: row.status,
  createdAt: row.createdAt,
  location: summary('locations', row.locationId),
})

const byDueAt = (a, b) => (a.dueAt ?? '9999').localeCompare(b.dueAt ?? '9999')

/** Per-request context shared by every section, so each collection is scoped once. */
function createContext(user) {
  const cache = new Map()
  const rows = (def) => {
    if (!cache.has(def.name)) cache.set(def.name, visibleRows(def, user))
    return cache.get(def.name)
  }
  /** Rows of `def` the caller would get from GET /<def.name>?<filters>. */
  const where = (def, filters) => applyFilters(rows(def), filters, def, { user })
  /**
   * A dashboard tile. `resource` is included only when the tile links to a
   * different list than its section's.
   */
  const tile = (key, def, filters, { resource } = {}) => ({
    key,
    count: where(def, filters).length,
    filters,
    ...(resource ? { resource } : {}),
  })
  /**
   * A chart series: the same tile shape, one entry per society-local day from `from` to
   * `to` and keyed by that date, so a point can be plotted and still deep-link to its day.
   * `dateFilters` names the two range filters to pin, e.g. `['dueFrom', 'dueTo']`.
   */
  const dailySeries = (def, { from, to, filters = {}, dateFilters = ['from', 'to'] }) =>
    eachDate(from, to).map((date) =>
      tile(date, def, { ...filters, [dateFilters[0]]: date, [dateFilters[1]]: date }),
    )
  /** A breakdown over mutually exclusive values of one field, in the given order. */
  const breakdown = (def, field, values, filters = {}) =>
    values.map((value) => tile(value, def, { ...filters, [field]: value }))
  return {
    user,
    rows,
    where,
    tile,
    dailySeries,
    breakdown,
    now: Date.now(),
    today: societyToday(user.societyId),
    offset: societyOffset(user.societyId),
  }
}

// ── Sections ────────────────────────────────────────────────────────────────

function complaintsSection({ tile, breakdown }) {
  return {
    resource: 'complaints',
    /** Open complaints by priority. Mutually exclusive, so it reads as one whole. */
    byPriority: breakdown(complaintDef, 'priority', PRIORITIES, { status: RESIDENT_OPEN }),
    tiles: [
      tile('new', complaintDef, { status: 'submitted' }),
      tile('under_review', complaintDef, { status: 'under_review,need_information' }),
      tile('unassigned', complaintDef, { status: 'accepted,reopened' }),
      tile('in_progress', complaintDef, { status: 'assigned,in_progress' }),
      tile('awaiting_closure', complaintDef, { status: 'resolved' }),
      tile('overdue', complaintDef, { status: RESIDENT_OPEN, overdue: 'true' }),
      tile('escalated', complaintDef, { status: RESIDENT_OPEN, escalated: 'true' }),
      tile('emergency_open', complaintDef, { status: RESIDENT_OPEN, priority: 'emergency' }),
    ],
  }
}

function workOrdersSection({ tile, today }) {
  return {
    resource: 'work-orders',
    tiles: [
      tile('unassigned', workOrderDef, { status: 'unassigned' }),
      tile('in_progress', workOrderDef, { status: 'assigned,accepted,in_progress,paused' }),
      tile('awaiting_verification', workOrderDef, { status: 'submitted' }),
      tile('due_today', workOrderDef, { status: WO_OPEN, dueOn: today }),
      tile('overdue', workOrderDef, { status: WO_OPEN, overdue: 'true' }),
    ],
  }
}

function verificationQueueSection({ tile, where, user }) {
  const waiting = where(workOrderDef, { status: 'submitted' }).sort((a, b) => (a.submittedAt ?? '').localeCompare(b.submittedAt ?? ''))
  return {
    resource: 'work-orders',
    tiles: [tile('awaiting_verification', workOrderDef, { status: 'submitted' })],
    items: waiting.slice(0, 5).map((row) => compactWorkOrder(row, user)),
  }
}

function maintenanceSection({ tile, dailySeries, today }) {
  return {
    resource: 'work-orders',
    /** Preventive work falling due on each of the next seven days. */
    dueByDay: dailySeries(workOrderDef, {
      from: today,
      to: addDays(today, 6),
      filters: { source: 'preventive', status: WO_OPEN },
      dateFilters: ['dueFrom', 'dueTo'],
    }),
    tiles: [
      tile('due_next_7_days', workOrderDef, { source: 'preventive', status: WO_OPEN, dueFrom: today, dueTo: addDays(today, 6) }),
      tile('overdue', workOrderDef, { source: 'preventive', status: WO_OPEN, overdue: 'true' }),
    ],
  }
}

function teamSection({ tile, user, today }) {
  const staffFilter = can(user, 'attendance.view.all') ? null : supervisedStaffIds(user)
  const scheduled = publishedAssignments(user.societyId, { from: today, to: today }).filter((row) => !staffFilter || staffFilter.has(row.staffId))
  return {
    resource: 'attendance',
    date: today,
    /** Context for the tiles ("12 of 15 checked in"). Not a tile: duties are not a list resource. */
    scheduled: scheduled.length,
    tiles: [
      tile('checked_in', attendanceDef, { date: today, checkedIn: 'true' }),
      tile('late', attendanceDef, { date: today, status: 'late' }),
      tile('absent', attendanceDef, { date: today, status: 'absent' }),
      ...(canAny(user, ['leave.view.all', 'leave.view.scoped'])
        ? [tile('on_leave', leaveDef, { status: 'approved', activeOn: today }, { resource: 'leave-requests' })]
        : []),
      ...(can(user, 'roster.view.all') ? [tile('rosters_need_cover', rosterDef, { needsReplacement: 'true' }, { resource: 'rosters' })] : []),
    ],
  }
}

function leaveApprovalsSection({ tile, user }) {
  const statuses = new Set([
    ...(can(user, 'leave.approve') ? ['pending', 'recommended'] : []),
    ...(can(user, 'leave.recommend') ? ['pending', 'clarification_requested'] : []),
  ])
  return {
    resource: 'leave-requests',
    tiles: [tile('awaiting_decision', leaveDef, { mine: 'false', status: [...statuses].join(',') })],
  }
}

function incidentsSection({ tile, where, breakdown, dailySeries, today }) {
  const severityRank = { emergency: 0, high: 1, medium: 2, low: 3 }
  const open = where(incidentDef, { open: 'true' }).sort((a, b) => severityRank[a.severity] - severityRank[b.severity] || b.createdAt.localeCompare(a.createdAt))
  return {
    resource: 'incidents',
    /** Open incidents by severity: how bad the backlog is, not just how big. */
    bySeverity: breakdown(incidentDef, 'severity', INCIDENT_SEVERITIES, { open: 'true' }),
    /** Incidents reported on each of the last 14 days. */
    trend: dailySeries(incidentDef, { from: addDays(today, -13), to: today }),
    tiles: [
      tile('open', incidentDef, { open: 'true' }),
      tile('emergency_open', incidentDef, { open: 'true', severity: 'emergency' }),
      tile('last_7_days', incidentDef, { from: addDays(today, -6) }),
    ],
    items: open.slice(0, 5).map(compactIncident),
  }
}

function patrolsSection({ tile, where, dailySeries, today }) {
  const roundsToday = where(patrolRoundDef, { from: today, to: today })
  return {
    resource: 'patrol-rounds',
    date: today,
    /** Rounds completed on each of the last seven days. */
    trend: dailySeries(patrolRoundDef, {
      from: addDays(today, -6),
      to: today,
      filters: { status: 'completed' },
    }),
    tiles: [
      tile('completed_today', patrolRoundDef, { status: 'completed', from: today, to: today }),
      tile('in_progress', patrolRoundDef, { status: 'in_progress', from: today, to: today }),
    ],
    issuesFoundToday: roundsToday.reduce((sum, row) => sum + row.results.filter((result) => !result.ok).length, 0),
  }
}

function staffMessagesSection({ tile }) {
  return {
    resource: 'staff-messages',
    tiles: [
      tile('open', staffMessageDef, { status: 'open,acknowledged' }),
      tile('critical', staffMessageDef, { status: 'open,acknowledged', priority: 'critical' }),
    ],
  }
}

/** 30-day KPIs over what the caller can see: society-wide for admin/committee, zone-only for supervisors. */
function performanceSection({ rows, user, now }) {
  const since = now - 30 * DAY_MS
  const complaints = rows(complaintDef)
  const recent = complaints.filter((row) => Date.parse(row.createdAt) >= since)
  const finished = recent.filter((row) => ['resolved', 'closed'].includes(row.status) && row.closureReason !== 'duplicate')
  const slaMet = finished.filter((row) => complaintSla(row).resolution === 'met').length
  const closedRecently = complaints.filter((row) => row.closedAt && Date.parse(row.closedAt) >= since)
  const hours = finished.map((row) => (Date.parse(row.resolvedAt ?? row.closedAt) - Date.parse(row.createdAt)) / 3_600_000)
  const preventive = rows(workOrderDef).filter((row) => row.source === 'preventive' && row.dueAt && Date.parse(row.dueAt) >= since && Date.parse(row.dueAt) <= now)
  const preventiveOnTime = preventive.filter((row) => row.status === 'closed' && Date.parse(row.closedAt) <= Date.parse(row.dueAt) + DAY_MS).length
  const percent = (part, whole) => (whole ? Math.round((part / whole) * 100) : null)
  return {
    resource: 'reports',
    period: { from: new Date(since).toISOString(), to: new Date(now).toISOString() },
    kpis: {
      complaintsReceived: recent.length,
      slaCompliancePercent: percent(slaMet, finished.length),
      averageResolutionHours: hours.length ? Math.round((hours.reduce((a, b) => a + b, 0) / hours.length) * 10) / 10 : null,
      reopenRatePercent: percent(closedRecently.filter((row) => row.reopenCount > 0).length, closedRecently.length),
      preventiveCompletionPercent: percent(preventiveOnTime, preventive.length),
    },
    criticalEscalations: complaints
      .filter((row) => !['closed', 'rejected'].includes(row.status) && (row.escalationLevel ?? 0) >= 3)
      .sort((a, b) => (b.escalationLevel ?? 0) - (a.escalationLevel ?? 0))
      .slice(0, 5)
      .map((row) => compactComplaint(row, user)),
  }
}

function myTasksSection({ tile, where, user, today }) {
  const open = where(workOrderDef, { mine: 'true', status: WO_OPEN })
  return {
    resource: 'work-orders',
    tiles: [
      tile('assigned', workOrderDef, { mine: 'true', status: 'assigned' }),
      tile('in_progress', workOrderDef, { mine: 'true', status: 'accepted,in_progress,paused' }),
      tile('due_today', workOrderDef, { mine: 'true', status: WO_OPEN, dueOn: today }),
      tile('overdue', workOrderDef, { mine: 'true', status: WO_OPEN, overdue: 'true' }),
    ],
    items: [...open].sort(byDueAt).slice(0, 5).map((row) => compactWorkOrder(row, user)),
  }
}

function myDutySection({ user, today }) {
  const duties = publishedAssignments(user.societyId, { from: today, to: addDays(today, 6), staffId: user.id }).sort((a, b) => a.date.localeCompare(b.date))
  const todayDuty = duties.find((row) => row.date === today) ?? null
  const profile = findById('staff-profiles', user.staffProfileId)
  return {
    resource: 'rosters',
    date: today,
    today: todayDuty ? presentAssignment(todayDuty, user) : null,
    attendance: can(user, 'attendance.self') ? (filter('attendance', (row) => row.staffId === user.id && row.date === today)[0] ?? null) : null,
    supervisor: userSummary(profile?.supervisorId, user),
    upcoming: duties.filter((row) => row.date !== today).map((row) => presentAssignment(row, user)),
  }
}

function myLeaveSection({ tile, where, today }) {
  const next = where(leaveDef, { mine: 'true', status: 'approved' })
    .filter((row) => row.endDate >= today)
    .sort((a, b) => a.startDate.localeCompare(b.startDate))[0]
  return {
    resource: 'leave-requests',
    tiles: [tile('pending', leaveDef, { mine: 'true', status: 'pending,recommended,clarification_requested' })],
    next: next ? { id: next.id, referenceNo: next.referenceNo, type: next.type, startDate: next.startDate, endDate: next.endDate } : null,
  }
}

function myComplaintsSection({ tile, where, user }) {
  // Owners also see complaints their tenants chose to share with them.
  const sharedVisible = !canAny(user, ['complaint.view.all', 'complaint.view.scoped']) && where(complaintDef, { shared: 'true' }).length > 0
  return {
    resource: 'complaints',
    tiles: [
      tile('open', complaintDef, { mine: 'true', status: RESIDENT_OPEN }),
      tile('need_information', complaintDef, { mine: 'true', status: 'need_information' }),
      tile('resolved', complaintDef, { mine: 'true', status: 'resolved' }),
      tile('awaiting_feedback', complaintDef, { mine: 'true', feedback: 'missing' }),
      ...(sharedVisible ? [tile('shared_with_me', complaintDef, { shared: 'true', status: RESIDENT_OPEN })] : []),
    ],
    items: where(complaintDef, { mine: 'true' })
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .slice(0, 5)
      .map((row) => compactComplaint(row, user)),
  }
}

function propertiesSection({ user }) {
  const memberships = filter('memberships', (row) => row.userId === user.id && row.status === 'active')
  return {
    resource: 'properties',
    items: memberships.map((row) => {
      const property = findById('properties', row.propertyId)
      return {
        id: property.id,
        unitCode: property.unitCode,
        relationship: row.relationship,
        occupancyStatus: property.occupancyStatus,
        block: summary('blocks', property.blockId),
      }
    }),
  }
}

function announcementsSection({ tile, where, user }) {
  const live = where(announcementDef, { live: 'true' }).sort((a, b) => (b.effectiveAt ?? '').localeCompare(a.effectiveAt ?? ''))
  const acked = new Set(filter('announcement-acks', (row) => row.userId === user.id).map((row) => row.announcementId))
  return {
    resource: 'announcements',
    tiles: [tile('unacknowledged', announcementDef, { live: 'true', unacknowledged: 'true' })],
    items: live.slice(0, 3).map((row) => ({
      id: row.id,
      title: row.title,
      titleBn: row.titleBn,
      priority: row.priority,
      requiresAck: row.requiresAck,
      acknowledged: acked.has(row.id),
      effectiveAt: row.effectiveAt,
    })),
  }
}

function emergencyContactsSection({ where }) {
  return {
    resource: 'emergency-contacts',
    items: where(emergencyContactDef, { isActive: 'true' })
      .sort((a, b) => a.sortOrder - b.sortOrder)
      .slice(0, 6)
      .map((row) => ({ id: row.id, name: row.name, nameBn: row.nameBn, category: row.category, phone: row.phone, available24h: row.available24h })),
  }
}

/** Section key → [visible when…, builder]. The order here is the default display order. */
export const DASHBOARD_SECTIONS = {
  myDuty: [(user) => can(user, 'roster.view.own'), myDutySection],
  myTasks: [(user) => can(user, 'work-order.execute'), myTasksSection],
  myComplaints: [(user) => can(user, 'complaint.view.own'), myComplaintsSection],
  properties: [(user) => can(user, 'property.view.own'), propertiesSection],
  complaints: [(user) => canAny(user, ['complaint.view.all', 'complaint.view.scoped']), complaintsSection],
  workOrders: [(user) => canAny(user, ['work-order.view.all', 'work-order.view.scoped']), workOrdersSection],
  verificationQueue: [(user) => can(user, 'work-order.verify'), verificationQueueSection],
  incidents: [(user) => can(user, 'incident.view.all'), incidentsSection],
  patrols: [(user) => canAny(user, ['patrol.record', 'patrol.manage']), patrolsSection],
  team: [(user) => canAny(user, ['attendance.view.all', 'attendance.view.scoped']), teamSection],
  leaveApprovals: [(user) => canAny(user, ['leave.approve', 'leave.recommend']), leaveApprovalsSection],
  staffMessages: [(user) => can(user, 'staff-message.view.all'), staffMessagesSection],
  maintenance: [(user) => can(user, 'maintenance.view'), maintenanceSection],
  performance: [(user) => canAny(user, ['report.view.all', 'report.view.scoped']), performanceSection],
  myLeave: [(user) => can(user, 'leave.request'), myLeaveSection],
  announcements: [(user) => can(user, 'announcement.view'), announcementsSection],
  emergencyContacts: [(user) => can(user, 'emergency-contact.view'), emergencyContactsSection],
}

function scopeOf(user) {
  if (canAny(user, ['complaint.view.all', 'work-order.view.all'])) return { level: 'society', zones: [] }
  if (canAny(user, ['complaint.view.scoped', 'work-order.view.scoped'])) return { level: 'zone', zones: user.zoneIds.map((id) => summary('blocks', id)) }
  return { level: 'self', zones: [] }
}

export const router = createRouter()

/** GET /dashboard/summary[?sections=myTasks,announcements] */
router.get(
  '/summary',
  handle((req, res) => {
    const user = req.user
    const requested = typeof req.query.sections === 'string' && req.query.sections ? new Set(req.query.sections.split(',')) : null
    const context = createContext(user)
    const sections = {}
    for (const [key, [visible, build]] of Object.entries(DASHBOARD_SECTIONS)) {
      if (requested && !requested.has(key)) continue
      if (visible(user)) sections[key] = build(context)
    }
    sendData(res, {
      generatedAt: nowIso(),
      date: context.today,
      timezone: getSociety(user.societyId)?.timezone ?? 'Asia/Dhaka',
      scope: scopeOf(user),
      sections,
    })
  }),
)

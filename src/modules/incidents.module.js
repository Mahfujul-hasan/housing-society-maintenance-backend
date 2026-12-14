import { can } from '../auth/context.js'
import { authorize } from '../auth/middleware.js'
import { audit } from '../core/audit.js'
import { ATTACHMENT_IDS_RULE, resolveAttachments } from '../core/attachments.js'
import { createRouter, getVisible, registerCrud } from '../core/crud.js'
import { findById, insert, save } from '../core/db.js'
import { conflict, fieldError, handle, sendData } from '../core/http.js'
import { notify } from '../core/notify.js'
import { summary, userSummary } from '../core/present.js'
import { newId, nextReference } from '../core/refs.js'
import { nowIso } from '../core/time.js'
import { validate } from '../core/validate.js'
import { PRIORITIES } from '../domain/complaint-machine.js'
import { adminIds, supervisorsForBlock, usersWithRoles } from '../domain/recipients.js'
import { CHECKLIST_ITEM_RULE, createWorkOrder } from '../domain/work-orders.js'

export const INCIDENT_TYPES = ['fire', 'medical', 'security_threat', 'flooding', 'electrical_hazard', 'structural', 'suspicious_activity', 'other']
export const INCIDENT_SEVERITIES = ['emergency', 'high', 'medium', 'low']
const OPEN = ['reported', 'acknowledged', 'responding', 'stabilized']

export function incidentActions(incident, user) {
  const actions = []
  const respond = can(user, 'incident.respond') || can(user, 'incident.manage')
  const when = (condition, action) => condition && actions.push(action)
  when(respond && incident.status === 'reported', 'acknowledge')
  when(respond && OPEN.includes(incident.status), 'add_update')
  when(respond && ['acknowledged', 'responding'].includes(incident.status), 'stabilize')
  when(can(user, 'incident.manage') && can(user, 'work-order.create') && OPEN.includes(incident.status), 'create_work_order')
  when(can(user, 'incident.manage') && OPEN.includes(incident.status), 'close')
  return actions
}

export const incidentDef = {
  name: 'incidents',
  entity: 'incident',
  label: 'Incident',
  permissions: { read: ['incident.view.all', 'incident.view.own'] },
  scope: (user) => (can(user, 'incident.view.all') ? null : (row) => row.reporterId === user.id),
  filters: ['status', 'type', 'severity', 'blockId', 'locationId', 'reporterId'],
  customFilters: { open: (row, value) => OPEN.includes(row.status) === (value === 'true') },
  search: ['referenceNo', 'title', 'description', 'locationDetail'],
  present: (incident, viewer) => ({
    ...incident,
    location: summary('locations', incident.locationId),
    block: summary('blocks', incident.blockId),
    reporter: userSummary(incident.reporterId, viewer),
    acknowledgedBy: userSummary(incident.acknowledgedBy, viewer),
    updates: incident.updates.map((row) => ({ ...row, actor: userSummary(row.actorId, viewer) })),
    allowedActions: incidentActions(incident, viewer),
  }),
}

const present = (row, user) => incidentDef.present({ ...row }, user)
const load = (req) => getVisible(incidentDef, req.params.id, req.user)

function responders(incident) {
  return [...adminIds(incident.societyId), ...supervisorsForBlock(incident.societyId, incident.blockId), ...usersWithRoles(incident.societyId, ['security'])]
}

function addUpdate(incident, user, update) {
  incident.updates = [...incident.updates, { id: newId(), at: nowIso(), actorId: user.id, ...update }]
  incident.updatedAt = nowIso()
}

export const router = createRouter()

router.post(
  '/',
  authorize('incident.report'),
  handle((req, res) => {
    const input = validate(req.body, {
      type: { type: 'enum', required: true, values: INCIDENT_TYPES },
      severity: { type: 'enum', values: INCIDENT_SEVERITIES, default: 'high' },
      title: { type: 'string', required: true, min: 3, max: 150 },
      description: { type: 'text', required: true, min: 3, max: 3000 },
      locationId: { type: 'id', ref: 'locations' },
      blockId: { type: 'id', ref: 'blocks' },
      locationDetail: { type: 'string', max: 255 },
      attachmentIds: ATTACHMENT_IDS_RULE,
    })
    if (!input.locationId && !input.blockId && !input.locationDetail) throw fieldError('locationId', 'tell us where this is happening')
    const stamp = nowIso()
    const incident = {
      id: newId(),
      societyId: req.user.societyId,
      referenceNo: nextReference('INC'),
      type: input.type,
      severity: input.severity,
      title: input.title,
      description: input.description,
      locationId: input.locationId ?? null,
      blockId: input.blockId ?? findById('locations', input.locationId)?.blockId ?? null,
      locationDetail: input.locationDetail ?? null,
      attachments: resolveAttachments(input.attachmentIds, req.user),
      reporterId: req.user.id,
      status: 'reported',
      acknowledgedBy: null,
      acknowledgedAt: null,
      updates: [],
      workOrderIds: [],
      closureSummary: null,
      reviewNotes: null,
      closedBy: null,
      closedAt: null,
      createdAt: stamp,
      updatedAt: stamp,
      createdBy: req.user.id,
    }
    insert('incidents', incident)
    notify(responders(incident), {
      societyId: incident.societyId,
      type: incident.severity === 'emergency' ? 'incident.emergency' : 'incident.reported',
      params: { referenceNo: incident.referenceNo, title: incident.title, type: incident.type },
      entityType: 'incident',
      entityId: incident.id,
      priority: incident.severity === 'emergency' ? 'critical' : 'important',
      actorId: req.user.id,
    })
    audit(req.user, 'incident.reported', 'incident', incident.id, { metadata: { severity: incident.severity } })
    save()
    sendData(res, present(incident, req.user), 201)
  }),
)

router.post(
  '/:id/acknowledge',
  authorize('incident.respond', 'incident.manage'),
  handle((req, res) => {
    const incident = load(req)
    if (incident.status !== 'reported') throw conflict('Incident has already been acknowledged')
    Object.assign(incident, { status: 'acknowledged', acknowledgedBy: req.user.id, acknowledgedAt: nowIso() })
    addUpdate(incident, req.user, { type: 'acknowledged', note: null, riskLevel: null })
    notify([incident.reporterId], { societyId: incident.societyId, type: 'incident.acknowledged', params: { referenceNo: incident.referenceNo }, entityType: 'incident', entityId: incident.id, actorId: req.user.id })
    save()
    sendData(res, present(incident, req.user))
  }),
)

router.post(
  '/:id/updates',
  authorize('incident.respond', 'incident.manage'),
  handle((req, res) => {
    const incident = load(req)
    if (!OPEN.includes(incident.status)) throw conflict('Incident is closed')
    const input = validate(req.body, {
      type: { type: 'enum', required: true, values: ['arrival', 'action', 'risk_update', 'note'] },
      note: { type: 'text', required: true, min: 2, max: 2000 },
      riskLevel: { type: 'enum', values: ['high', 'medium', 'low', 'none'] },
    })
    addUpdate(incident, req.user, { ...input, riskLevel: input.riskLevel ?? null })
    if (['reported', 'acknowledged'].includes(incident.status)) {
      Object.assign(incident, { status: 'responding', acknowledgedBy: incident.acknowledgedBy ?? req.user.id, acknowledgedAt: incident.acknowledgedAt ?? nowIso() })
    }
    save()
    sendData(res, present(incident, req.user), 201)
  }),
)

router.post(
  '/:id/stabilize',
  authorize('incident.respond', 'incident.manage'),
  handle((req, res) => {
    const incident = load(req)
    if (!['acknowledged', 'responding'].includes(incident.status)) throw conflict(`Cannot stabilise an incident that is "${incident.status}"`)
    const { note } = validate(req.body, { note: { type: 'text', max: 2000 } })
    incident.status = 'stabilized'
    addUpdate(incident, req.user, { type: 'stabilized', note: note ?? null, riskLevel: 'low' })
    save()
    sendData(res, present(incident, req.user))
  }),
)

router.post(
  '/:id/work-orders',
  authorize('incident.manage'),
  authorize('work-order.create'),
  handle((req, res) => {
    const incident = load(req)
    if (!OPEN.includes(incident.status)) throw conflict('Incident is closed')
    const { attachmentIds, ...input } = validate(req.body, {
      title: { type: 'string', max: 150 },
      scope: { type: 'text', required: true, min: 5, max: 3000 },
      priority: { type: 'enum', values: PRIORITIES },
      locationId: { type: 'id', ref: 'locations' },
      blockId: { type: 'id', ref: 'blocks' },
      assetId: { type: 'id', ref: 'assets' },
      assigneeId: { type: 'id', ref: 'users' },
      teamId: { type: 'id', ref: 'teams' },
      requiredSkillId: { type: 'id', ref: 'skills' },
      overrideReason: { type: 'string', max: 500 },
      dueAt: 'datetime',
      checklist: { type: 'array', of: CHECKLIST_ITEM_RULE, max: 30 },
      safetyNotes: { type: 'text', max: 1000 },
      attachmentIds: ATTACHMENT_IDS_RULE,
    })
    // The caller may place the repair itself; left out, it inherits the incident's place.
    const placed = input.locationId || input.blockId || input.assetId
    const workOrder = createWorkOrder(
      {
        ...input,
        title: input.title ?? `Follow-up: ${incident.title}`,
        source: 'emergency',
        incidentId: incident.id,
        locationId: placed ? input.locationId : incident.locationId,
        blockId: placed ? input.blockId : incident.blockId,
        assetId: placed ? input.assetId : null,
        priority: input.priority ?? incident.severity,
        attachments: resolveAttachments(attachmentIds, req.user),
      },
      req.user,
    )
    incident.workOrderIds = [...incident.workOrderIds, workOrder.id]
    addUpdate(incident, req.user, { type: 'work_order_created', note: workOrder.referenceNo, riskLevel: null })
    save()
    sendData(res, { incident: present(incident, req.user), workOrder: { id: workOrder.id, referenceNo: workOrder.referenceNo, status: workOrder.status } }, 201)
  }),
)

router.post(
  '/:id/close',
  authorize('incident.manage'),
  handle((req, res) => {
    const incident = load(req)
    if (!OPEN.includes(incident.status)) throw conflict('Incident is already closed')
    const input = validate(req.body, {
      summary: { type: 'text', required: true, min: 5, max: 3000 },
      reviewNotes: { type: 'text', max: 3000 },
    })
    Object.assign(incident, { status: 'closed', closureSummary: input.summary, reviewNotes: input.reviewNotes ?? null, closedBy: req.user.id, closedAt: nowIso(), updatedAt: nowIso() })
    notify([incident.reporterId], { societyId: incident.societyId, type: 'incident.closed', params: { referenceNo: incident.referenceNo }, entityType: 'incident', entityId: incident.id, actorId: req.user.id })
    audit(req.user, 'incident.closed', 'incident', incident.id)
    save()
    sendData(res, present(incident, req.user))
  }),
)

registerCrud(router, incidentDef)

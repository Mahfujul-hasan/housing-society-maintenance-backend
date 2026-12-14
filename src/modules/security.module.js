import { can } from '../auth/context.js'
import { createRouter, registerCrud } from '../core/crud.js'
import { findById } from '../core/db.js'
import { conflict, fieldError, forbidden } from '../core/http.js'
import { summary, userSummary } from '../core/present.js'
import { newId } from '../core/refs.js'
import { nowIso } from '../core/time.js'

// ── Patrol checklists (templates) ───────────────────────────────────────────
const ITEM_RULE = { type: 'object', shape: { label: { type: 'string', required: true, max: 200 }, labelBn: { type: 'string', max: 200 } } }

export const patrolChecklistDef = {
  name: 'patrol-checklists',
  entity: 'patrol_checklist',
  label: 'Patrol checklist',
  permissions: { read: 'patrol.view', create: 'patrol.manage', update: 'patrol.manage', delete: 'patrol.manage' },
  filters: ['isActive', 'shiftId'],
  search: ['name', 'nameBn'],
  defaultSort: 'name',
  softDelete: true,
  audit: true,
  schema: {
    name: { type: 'string', required: true, max: 120 },
    nameBn: { type: 'string', max: 120 },
    description: 'text',
    items: { type: 'array', required: true, min: 1, max: 50, of: ITEM_RULE },
    locationIds: { type: 'array', of: { type: 'id', ref: 'locations' }, unique: true, default: [] },
    shiftId: { type: 'id', ref: 'shifts' },
    isActive: { type: 'boolean', default: true },
  },
  beforeCreate: (record) => ({ ...record, items: record.items.map((item) => ({ id: newId(), ...item })) }),
  beforeUpdate: (changes) => (changes.items ? { ...changes, items: changes.items.map((item) => ({ id: newId(), ...item })) } : changes),
  present: (checklist) => ({
    ...checklist,
    shift: summary('shifts', checklist.shiftId),
    locations: checklist.locationIds.map((id) => summary('locations', id)),
  }),
}

// ── Patrol rounds (what a guard actually checked) ───────────────────────────
const RESULT_RULE = {
  type: 'object',
  shape: { itemId: { type: 'string', required: true }, ok: { type: 'boolean', required: true }, note: { type: 'string', max: 500 } },
}

function checkResults(checklistId, results = []) {
  const checklist = findById('patrol-checklists', checklistId)
  const known = new Set(checklist?.items.map((item) => item.id))
  const unknown = results.find((result) => !known.has(result.itemId))
  if (unknown) throw fieldError('results', `item ${unknown.itemId} is not part of this checklist`)
}

export const patrolRoundDef = {
  name: 'patrol-rounds',
  entity: 'patrol_round',
  label: 'Patrol round',
  permissions: { read: 'patrol.view', create: 'patrol.record', update: 'patrol.record' },
  scope: (user) => (can(user, 'patrol.manage') || can(user, 'incident.view.all') ? null : (row) => row.guardId === user.id),
  filters: ['checklistId', 'guardId', 'status'],
  dateField: 'startedAt',
  defaultSort: '-startedAt',
  schema: {
    checklistId: { type: 'id', required: true, ref: 'patrol-checklists' },
    startedAt: 'datetime',
    completedAt: 'datetime',
    results: { type: 'array', of: RESULT_RULE, max: 50, default: [] },
    notes: 'text',
    incidentIds: { type: 'array', of: { type: 'id', ref: 'incidents' }, unique: true, default: [] },
  },
  updateSchema: {
    completedAt: 'datetime',
    results: { type: 'array', of: RESULT_RULE, max: 50 },
    notes: 'text',
    incidentIds: { type: 'array', of: { type: 'id', ref: 'incidents' }, unique: true },
  },
  beforeCreate: (record, req) => {
    checkResults(record.checklistId, record.results)
    return { ...record, guardId: req.user.id, startedAt: record.startedAt ?? nowIso(), completedAt: record.completedAt ?? null, status: record.completedAt ? 'completed' : 'in_progress' }
  },
  beforeUpdate: (changes, record, req) => {
    if (record.guardId !== req.user.id) throw forbidden('Only the guard who started this round can update it')
    if (record.status === 'completed') throw conflict('Completed rounds cannot be changed')
    if (changes.results) checkResults(record.checklistId, changes.results)
    return changes.completedAt ? { ...changes, status: 'completed' } : changes
  },
  present: (round, viewer) => ({
    ...round,
    checklist: summary('patrol-checklists', round.checklistId, ['id', 'name', 'nameBn']),
    guard: userSummary(round.guardId, viewer),
    issueCount: round.results.filter((result) => !result.ok).length,
  }),
}

// ── Emergency contacts ──────────────────────────────────────────────────────
export const emergencyContactDef = {
  name: 'emergency-contacts',
  entity: 'emergency_contact',
  label: 'Emergency contact',
  permissions: {
    read: 'emergency-contact.view',
    create: 'emergency-contact.manage',
    update: 'emergency-contact.manage',
    delete: 'emergency-contact.manage',
  },
  filters: ['category', 'isActive', 'available24h'],
  search: ['name', 'nameBn', 'phone'],
  defaultSort: 'sortOrder',
  softDelete: true,
  audit: true,
  schema: {
    name: { type: 'string', required: true, max: 120 },
    nameBn: { type: 'string', max: 120 },
    category: { type: 'enum', required: true, values: ['society_office', 'supervisor', 'security', 'fire', 'medical', 'police', 'utility', 'other'] },
    phone: { type: 'phone', required: true },
    alternatePhone: 'phone',
    available24h: { type: 'boolean', default: false },
    notes: { type: 'string', max: 300 },
    sortOrder: { type: 'integer', min: 0, default: 0 },
    isActive: { type: 'boolean', default: true },
  },
}

export const patrolChecklistsRouter = registerCrud(createRouter(), patrolChecklistDef)
export const patrolRoundsRouter = registerCrud(createRouter(), patrolRoundDef)
export const emergencyContactsRouter = registerCrud(createRouter(), emergencyContactDef)

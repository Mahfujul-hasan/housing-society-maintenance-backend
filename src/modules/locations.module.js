import { can } from '../auth/context.js'
import { authorize } from '../auth/middleware.js'
import { RESIDENT_ROLES } from '../auth/permissions.js'
import { audit } from '../core/audit.js'
import { createRouter, getVisible, registerCrud } from '../core/crud.js'
import { filter, findById, findOne, save } from '../core/db.js'
import { conflict, fieldError, handle, sendData } from '../core/http.js'
import { summary, userSummary } from '../core/present.js'
import { nowIso } from '../core/time.js'
import { validate } from '../core/validate.js'
import { WORK_ORDER_OPEN } from '../domain/work-orders.js'

export const LOCATION_TYPES = ['road', 'common_area', 'park', 'gate', 'utility', 'facility', 'drain', 'other']
export const CONDITIONS = ['good', 'fair', 'poor', 'critical']
const ASSET_TYPES = ['pump', 'generator', 'transformer', 'streetlight', 'motor', 'fire_equipment', 'lift', 'cctv', 'other']

// ── Blocks / zones ───────────────────────────────────────────────────────────
export const blockDef = {
  name: 'blocks',
  entity: 'block',
  label: 'Block',
  permissions: { read: 'location.view', create: 'location.manage', update: 'location.manage', delete: 'location.manage' },
  filters: ['isActive'],
  search: ['code', 'name', 'nameBn'],
  defaultSort: 'code',
  unique: ['code'],
  softDelete: true,
  audit: true,
  schema: {
    code: { type: 'string', required: true, max: 20 },
    name: { type: 'string', required: true, max: 100 },
    nameBn: { type: 'string', max: 100 },
    description: 'text',
    supervisorId: { type: 'id', ref: 'users' },
    isActive: { type: 'boolean', default: true },
  },
  present: (block, viewer) => ({
    ...block,
    supervisor: userSummary(block.supervisorId, viewer),
    propertyCount: filter('properties', (row) => row.blockId === block.id && !row.deletedAt).length,
    locationCount: filter('locations', (row) => row.blockId === block.id && !row.deletedAt).length,
  }),
}

// ── Roads, common areas, utility locations ──────────────────────────────────
export const locationDef = {
  name: 'locations',
  entity: 'location',
  label: 'Location',
  permissions: { read: 'location.view', create: 'location.manage', update: 'location.manage', delete: 'location.manage' },
  filters: ['type', 'blockId', 'condition', 'isActive'],
  search: ['code', 'name', 'nameBn', 'description'],
  defaultSort: 'code',
  unique: ['code'],
  softDelete: true,
  audit: true,
  schema: {
    code: { type: 'string', required: true, max: 30 },
    name: { type: 'string', required: true, max: 120 },
    nameBn: { type: 'string', max: 120 },
    type: { type: 'enum', required: true, values: LOCATION_TYPES },
    blockId: { type: 'id', ref: 'blocks' },
    description: 'text',
    accessNotes: 'text',
    latitude: { type: 'number', min: -90, max: 90 },
    longitude: { type: 'number', min: -180, max: 180 },
    condition: { type: 'enum', values: CONDITIONS, default: 'good' },
    isActive: { type: 'boolean', default: true },
  },
  defaults: () => ({ inspections: [], lastInspectedAt: null }),
  present: (location, _viewer, { detail } = {}) => {
    const output = { ...location, block: summary('blocks', location.blockId) }
    if (!detail) delete output.inspections
    return output
  },
}

// ── Properties / units ──────────────────────────────────────────────────────
export const propertyDef = {
  name: 'properties',
  entity: 'property',
  label: 'Property',
  permissions: {
    read: ['property.view.all', 'property.view.own'],
    create: 'location.manage',
    update: 'location.manage',
    delete: 'location.manage',
  },
  scope: (user) => (can(user, 'property.view.all') ? null : (row) => user.propertyIds.includes(row.id)),
  filters: ['blockId', 'type', 'occupancyStatus', 'isActive', 'roadLocationId'],
  search: ['unitCode'],
  defaultSort: 'unitCode',
  unique: ['unitCode'],
  softDelete: true,
  audit: true,
  schema: {
    unitCode: { type: 'string', required: true, max: 30 },
    blockId: { type: 'id', required: true, ref: 'blocks' },
    roadLocationId: { type: 'id', ref: 'locations' },
    floor: { type: 'integer', min: -5, max: 200 },
    type: { type: 'enum', values: ['flat', 'house', 'shop', 'plot'], default: 'flat' },
    occupancyStatus: { type: 'enum', values: ['owner_occupied', 'rented', 'vacant'], default: 'vacant' },
    notes: 'text',
    isActive: { type: 'boolean', default: true },
  },
  present: (property, viewer) => {
    const memberships = filter('memberships', (row) => row.propertyId === property.id && row.status === 'active')
    const visible = can(viewer, 'resident.view') ? memberships : memberships.filter((row) => row.userId === viewer.id)
    return {
      ...property,
      block: summary('blocks', property.blockId),
      road: summary('locations', property.roadLocationId),
      residents: visible.map((row) => ({
        membershipId: row.id,
        relationship: row.relationship,
        isPrimary: Boolean(row.isPrimary),
        user: userSummary(row.userId, viewer),
      })),
    }
  },
}

// ── Resident memberships (owner / tenant / family / representative) ────────
export const membershipDef = {
  name: 'memberships',
  entity: 'membership',
  label: 'Membership',
  permissions: { read: ['resident.view', 'property.view.own'], create: 'resident.manage', update: 'resident.manage' },
  scope: (user) => (can(user, 'resident.view') ? null : (row) => row.userId === user.id),
  filters: ['userId', 'propertyId', 'relationship', 'status'],
  dateField: 'startDate',
  defaultSort: '-startDate',
  audit: true,
  schema: {
    userId: { type: 'id', required: true, ref: 'users' },
    propertyId: { type: 'id', required: true, ref: 'properties' },
    relationship: { type: 'enum', required: true, values: ['owner', 'tenant', 'family_member', 'authorized_representative'] },
    startDate: { type: 'date', required: true },
    endDate: 'date',
    isPrimary: { type: 'boolean', default: false },
    notes: 'text',
  },
  updateSchema: {
    relationship: { type: 'enum', values: ['owner', 'tenant', 'family_member', 'authorized_representative'] },
    startDate: 'date',
    isPrimary: 'boolean',
    notes: 'text',
  },
  beforeCreate: (record) => {
    const user = findById('users', record.userId)
    if (!RESIDENT_ROLES.includes(user.role)) throw fieldError('userId', 'must be a tenant or owner account')
    const existing = findOne(
      'memberships',
      (row) => row.userId === record.userId && row.propertyId === record.propertyId && row.status === 'active',
    )
    if (existing) throw conflict('This person already has an active membership for the property')
    return { ...record, status: 'active', endDate: null, endReason: null }
  },
  present: (membership, viewer) => ({
    ...membership,
    user: userSummary(membership.userId, viewer),
    property: summary('properties', membership.propertyId, ['id', 'unitCode', 'blockId']),
  }),
}

// ── Assets ──────────────────────────────────────────────────────────────────
export const assetDef = {
  name: 'assets',
  entity: 'asset',
  label: 'Asset',
  permissions: { read: 'asset.view', create: 'asset.manage', update: 'asset.manage', delete: 'asset.manage' },
  filters: ['type', 'blockId', 'locationId', 'condition', 'isActive'],
  search: ['code', 'name', 'serialNumber', 'manufacturer'],
  defaultSort: 'code',
  unique: ['code'],
  softDelete: true,
  audit: true,
  schema: {
    code: { type: 'string', required: true, max: 30 },
    name: { type: 'string', required: true, max: 120 },
    nameBn: { type: 'string', max: 120 },
    type: { type: 'enum', required: true, values: ASSET_TYPES },
    locationId: { type: 'id', ref: 'locations' },
    blockId: { type: 'id', ref: 'blocks' },
    serialNumber: { type: 'string', max: 80 },
    manufacturer: { type: 'string', max: 80 },
    model: { type: 'string', max: 80 },
    installDate: 'date',
    warrantyUntil: 'date',
    lastServiceAt: 'datetime',
    nextServiceAt: 'datetime',
    condition: { type: 'enum', values: CONDITIONS, default: 'good' },
    notes: 'text',
    isActive: { type: 'boolean', default: true },
  },
  present: (asset) => ({
    ...asset,
    location: summary('locations', asset.locationId),
    block: summary('blocks', asset.blockId),
    maintenancePlanIds: filter('maintenance-plans', (row) => row.assetId === asset.id && !row.deletedAt).map((row) => row.id),
    openWorkOrderCount: filter('work-orders', (row) => row.assetId === asset.id && WORK_ORDER_OPEN.includes(row.status)).length,
  }),
}

export const blocksRouter = registerCrud(createRouter(), blockDef)

export const locationsRouter = createRouter()
locationsRouter.post(
  '/:id/inspections',
  authorize('location.manage', 'maintenance.manage'),
  handle((req, res) => {
    const location = getVisible(locationDef, req.params.id, req.user)
    const input = validate(req.body, {
      condition: { type: 'enum', required: true, values: CONDITIONS },
      note: { type: 'text', max: 2000 },
    })
    const stamp = nowIso()
    location.inspections = [...(location.inspections ?? []), { at: stamp, by: req.user.id, condition: input.condition, note: input.note ?? null }]
    Object.assign(location, { condition: input.condition, lastInspectedAt: stamp, updatedAt: stamp })
    audit(req.user, 'location.inspected', 'location', location.id, { metadata: input })
    save()
    sendData(res, locationDef.present({ ...location }, req.user, { detail: true }))
  }),
)
registerCrud(locationsRouter, locationDef)

export const propertiesRouter = registerCrud(createRouter(), propertyDef)

export const membershipsRouter = createRouter()
membershipsRouter.post(
  '/:id/end',
  authorize('resident.manage'),
  handle((req, res) => {
    const membership = getVisible(membershipDef, req.params.id, req.user)
    if (membership.status !== 'active') throw conflict('Membership has already ended')
    const input = validate(req.body, { endDate: { type: 'date', required: true }, reason: { type: 'string', max: 500 } })
    if (input.endDate < membership.startDate) throw fieldError('endDate', 'must be on or after the start date')
    Object.assign(membership, { status: 'ended', endDate: input.endDate, endReason: input.reason ?? null, updatedAt: nowIso() })
    audit(req.user, 'membership.ended', 'membership', membership.id, { reason: input.reason ?? null })
    save()
    sendData(res, membershipDef.present({ ...membership }, req.user))
  }),
)
registerCrud(membershipsRouter, membershipDef)

export const assetsRouter = createRouter()
assetsRouter.get(
  '/:id/history',
  authorize('asset.view'),
  handle((req, res) => {
    const asset = getVisible(assetDef, req.params.id, req.user)
    const history = filter('work-orders', (row) => row.assetId === asset.id)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map((row) => ({
        id: row.id,
        referenceNo: row.referenceNo,
        title: row.title,
        source: row.source,
        status: row.status,
        dueAt: row.dueAt,
        closedAt: row.closedAt,
        assignee: userSummary(row.assigneeId, req.user),
      }))
    sendData(res, history)
  }),
)
registerCrud(assetsRouter, assetDef)

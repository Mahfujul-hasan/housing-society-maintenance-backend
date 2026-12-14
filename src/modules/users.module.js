import { can } from '../auth/context.js'
import { authorize } from '../auth/middleware.js'
import { RESIDENT_ROLES, ROLES, STAFF_ROLES } from '../auth/permissions.js'
import { audit } from '../core/audit.js'
import { createRouter, getVisible, registerCrud } from '../core/crud.js'
import { filter, findById, findOne, save } from '../core/db.js'
import { conflict, forbidden, handle, sendData } from '../core/http.js'
import { canSeeContact, summary } from '../core/present.js'
import { newId } from '../core/refs.js'
import { nowIso } from '../core/time.js'
import { validate } from '../core/validate.js'
import { DEFAULT_PREFERENCES } from '../domain/preferences.js'

export const USER_STATUSES = ['invited', 'active', 'deactivated']
const ASSIGNABLE_ROLES = [...RESIDENT_ROLES, ...STAFF_ROLES]

/** Society Admin accounts are created by the Super Admin console, never here. */
export function canManageRole(user, role) {
  if (RESIDENT_ROLES.includes(role)) return can(user, 'resident.manage')
  if (STAFF_ROLES.includes(role)) return can(user, 'staff.manage')
  return false
}

function assertManageable(user, role) {
  if (!canManageRole(user, role)) {
    throw forbidden(role === ROLES.SOCIETY_ADMIN ? 'Society Admin accounts are managed by the Super Admin' : 'You cannot manage users with this role')
  }
}

function assertUniqueContact(record, excludeId = null) {
  for (const field of ['email', 'phone']) {
    const value = record[field]
    if (!value) continue
    const clash = findOne('users', (row) => row.id !== excludeId && String(row[field] ?? '').toLowerCase() === String(value).toLowerCase())
    if (clash) throw conflict(`Another account already uses this ${field}`, { field })
  }
}

export const userDef = {
  name: 'users',
  entity: 'user',
  label: 'User',
  permissions: {
    read: ['resident.view', 'staff.view'],
    create: ['resident.manage', 'staff.manage'],
    update: ['resident.manage', 'staff.manage'],
  },
  hidden: ['password', 'inviteToken'],
  filters: ['role', 'status'],
  search: ['name', 'email', 'phone'],
  defaultSort: 'name',
  audit: true,
  scope: (user) => {
    const residents = can(user, 'resident.view')
    const staff = can(user, 'staff.view')
    if (residents && staff) return null
    return (row) =>
      row.id === user.id || (residents && RESIDENT_ROLES.includes(row.role)) || (staff && STAFF_ROLES.includes(row.role))
  },
  schema: {
    name: { type: 'string', required: true, min: 2, max: 120 },
    email: 'email',
    phone: { type: 'phone', required: true },
    role: { type: 'enum', required: true, values: ASSIGNABLE_ROLES },
    password: { type: 'string', min: 8, max: 128 },
    language: { type: 'enum', values: ['en', 'bn'], default: 'en' },
    avatarUrl: { type: 'string', max: 500 },
  },
  updateSchema: {
    name: { type: 'string', min: 2, max: 120 },
    email: 'email',
    phone: 'phone',
    avatarUrl: { type: 'string', max: 500 },
  },
  beforeCreate: (record, req) => {
    assertManageable(req.user, record.role)
    assertUniqueContact(record)
    const { password, language, ...rest } = record
    return {
      ...rest,
      password: password ?? null,
      status: password ? 'active' : 'invited',
      inviteToken: password ? null : newId(),
      preferences: { ...DEFAULT_PREFERENCES, language },
      avatarUrl: rest.avatarUrl ?? null,
      email: rest.email ?? null,
      lastLoginAt: null,
    }
  },
  afterCreate: (record) => {
    if (record.inviteToken) console.log(`[mock-api] invite token for ${record.phone}: ${record.inviteToken}`)
  },
  beforeUpdate: (changes, record, req) => {
    assertManageable(req.user, record.role)
    assertUniqueContact(changes, record.id)
    return changes
  },
  present: (user, viewer, { detail } = {}) => {
    const output = { ...user }
    if (!canSeeContact(viewer, user)) {
      delete output.email
      delete output.phone
    }
    if (RESIDENT_ROLES.includes(user.role)) {
      output.units = filter('memberships', (row) => row.userId === user.id && row.status === 'active').map((row) => ({
        propertyId: row.propertyId,
        unitCode: findById('properties', row.propertyId)?.unitCode ?? null,
        relationship: row.relationship,
      }))
    }
    const profile = findOne('staff-profiles', (row) => row.userId === user.id && !row.deletedAt)
    if (profile) {
      output.staffProfile = {
        id: profile.id,
        employeeCode: profile.employeeCode,
        department: summary('departments', profile.departmentId),
        team: summary('teams', profile.teamId),
      }
    }
    if (detail) output.preferences = { ...DEFAULT_PREFERENCES, ...user.preferences }
    else delete output.preferences
    return output
  },
}

const reasonSchema = { reason: { type: 'string', required: true, min: 3, max: 500 } }

export const router = createRouter()

router.post(
  '/:id/deactivate',
  authorize('resident.manage', 'staff.manage'),
  handle((req, res) => {
    const user = getVisible(userDef, req.params.id, req.user)
    assertManageable(req.user, user.role)
    if (user.id === req.user.id) throw forbidden('You cannot deactivate your own account')
    const { reason } = validate(req.body, reasonSchema)
    // Deactivation keeps history (complaints, work orders) intact — never delete users.
    Object.assign(user, { status: 'deactivated', deactivatedAt: nowIso(), updatedAt: nowIso() })
    audit(req.user, 'user.deactivated', 'user', user.id, { reason })
    save()
    sendData(res, userDef.present({ ...user }, req.user))
  }),
)

router.post(
  '/:id/activate',
  authorize('resident.manage', 'staff.manage'),
  handle((req, res) => {
    const user = getVisible(userDef, req.params.id, req.user)
    assertManageable(req.user, user.role)
    Object.assign(user, { status: user.password ? 'active' : 'invited', deactivatedAt: null, updatedAt: nowIso() })
    audit(req.user, 'user.activated', 'user', user.id)
    save()
    sendData(res, userDef.present({ ...user }, req.user))
  }),
)

router.post(
  '/:id/change-role',
  authorize('resident.manage', 'staff.manage'),
  handle((req, res) => {
    const user = getVisible(userDef, req.params.id, req.user)
    const { role, reason } = validate(req.body, {
      role: { type: 'enum', required: true, values: ASSIGNABLE_ROLES },
      ...reasonSchema,
    })
    assertManageable(req.user, user.role)
    assertManageable(req.user, role)
    const previous = user.role
    Object.assign(user, { role, updatedAt: nowIso() })
    audit(req.user, 'user.role_changed', 'user', user.id, { changes: { role: { from: previous, to: role } }, reason })
    save()
    sendData(res, userDef.present({ ...user }, req.user))
  }),
)

router.post(
  '/:id/resend-invite',
  authorize('resident.manage', 'staff.manage'),
  handle((req, res) => {
    const user = getVisible(userDef, req.params.id, req.user)
    assertManageable(req.user, user.role)
    if (user.status !== 'invited') throw conflict('User has already activated the account')
    user.inviteToken = newId()
    console.log(`[mock-api] invite token for ${user.phone}: ${user.inviteToken}`)
    audit(req.user, 'user.invite_resent', 'user', user.id)
    save()
    sendData(res, { message: 'Invitation sent' })
  }),
)

registerCrud(router, userDef)

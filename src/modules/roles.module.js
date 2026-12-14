import { authorize } from '../auth/middleware.js'
import { ALL_PERMISSIONS, PERMISSION_GROUPS, ROLES } from '../auth/permissions.js'
import { audit } from '../core/audit.js'
import { createRouter, getVisible, registerCrud } from '../core/crud.js'
import { filter, save } from '../core/db.js'
import { forbidden, handle, sendData, unprocessable } from '../core/http.js'
import { nowIso } from '../core/time.js'
import { validate } from '../core/validate.js'

export const roleDef = {
  name: 'roles',
  entity: 'role',
  label: 'Role',
  permissions: { read: 'role.view' },
  search: ['code', 'name', 'nameBn'],
  defaultSort: 'name',
  present: (role) => ({
    ...role,
    userCount: filter('users', (user) => user.societyId === role.societyId && user.role === role.code && user.status !== 'deactivated').length,
    editable: role.code !== ROLES.SOCIETY_ADMIN,
  }),
}

export const router = createRouter()

router.put(
  '/:id/permissions',
  authorize('role.manage'),
  handle((req, res) => {
    const role = getVisible(roleDef, req.params.id, req.user)
    if (role.code === ROLES.SOCIETY_ADMIN) {
      throw forbidden('Society Admin permissions are managed by the platform (Super Admin)')
    }
    const { permissions, reason } = validate(req.body, {
      permissions: { type: 'array', required: true, of: { type: 'string' }, unique: true },
      reason: { type: 'string', max: 500 },
    })
    const unknown = permissions.filter((permission) => !ALL_PERMISSIONS.includes(permission))
    if (unknown.length) throw unprocessable('Validation failed', [{ field: 'permissions', message: `unknown permission(s): ${unknown.join(', ')}` }])

    const added = permissions.filter((permission) => !role.permissions.includes(permission))
    const removed = role.permissions.filter((permission) => !permissions.includes(permission))
    role.permissions = [...permissions].sort()
    role.updatedAt = nowIso()
    role.updatedBy = req.user.id

    audit(req.user, 'role.permissions_changed', 'role', role.id, { changes: { added, removed }, reason: reason ?? null })
    save()
    sendData(res, roleDef.present(role))
  }),
)

registerCrud(router, roleDef)

export const permissionsRouter = createRouter()

permissionsRouter.get(
  '/',
  authorize('role.view'),
  handle((_req, res) => sendData(res, PERMISSION_GROUPS)),
)

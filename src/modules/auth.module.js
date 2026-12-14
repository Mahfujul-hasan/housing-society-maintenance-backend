import { config } from '../config.js'
import { buildAuthContext } from '../auth/context.js'
import { authenticate } from '../auth/middleware.js'
import { signToken, verifyToken } from '../auth/token.js'
import { audit } from '../core/audit.js'
import { createRouter } from '../core/crud.js'
import { filter, findById, findOne, insert, save, table } from '../core/db.js'
import { forbidden, handle, sendData, sendEmpty, unauthorized, unprocessable } from '../core/http.js'
import { newId } from '../core/refs.js'
import { addMinutes, nowIso } from '../core/time.js'
import { validate } from '../core/validate.js'
import { DEFAULT_PREFERENCES } from '../domain/preferences.js'

export { DEFAULT_PREFERENCES }

const actorOf = (user, req) => ({ id: user.id, role: user.role, name: user.name, societyId: user.societyId, ip: req.ip })

/** Session payload returned by login/refresh/me. Permissions drive every UI decision. */
export function authUserView(user) {
  const context = buildAuthContext(user)
  const role = findOne('roles', (row) => row.societyId === user.societyId && row.code === user.role)
  const society = findById('societies', user.societyId)
  const staffProfile = context.staffProfileId ? findById('staff-profiles', context.staffProfileId) : null

  return {
    id: user.id,
    name: user.name,
    email: user.email ?? null,
    phone: user.phone ?? null,
    avatarUrl: user.avatarUrl ?? null,
    role: user.role,
    roleName: role?.name ?? user.role,
    roleNameBn: role?.nameBn ?? null,
    permissions: [...context.permissions].sort(),
    society: society
      ? {
          id: society.id,
          code: society.code,
          name: society.name,
          nameBn: society.nameBn ?? null,
          timezone: society.timezone,
          utcOffsetMinutes: society.utcOffsetMinutes,
          defaultLanguage: society.defaultLanguage,
          logoUrl: society.logoUrl ?? null,
        }
      : null,
    preferences: { ...DEFAULT_PREFERENCES, ...user.preferences },
    staffProfile: staffProfile
      ? {
          id: staffProfile.id,
          employeeCode: staffProfile.employeeCode,
          departmentId: staffProfile.departmentId ?? null,
          teamId: staffProfile.teamId ?? null,
          supervisorId: staffProfile.supervisorId ?? null,
          zoneIds: staffProfile.zoneIds ?? [],
        }
      : null,
    memberships: filter('memberships', (row) => row.userId === user.id && row.status === 'active').map((row) => {
      const property = findById('properties', row.propertyId)
      return {
        id: row.id,
        propertyId: row.propertyId,
        unitCode: property?.unitCode ?? null,
        blockId: property?.blockId ?? null,
        relationship: row.relationship,
        isPrimary: Boolean(row.isPrimary),
      }
    }),
    lastLoginAt: user.lastLoginAt ?? null,
  }
}

function issueTokens(user) {
  return {
    tokenType: 'Bearer',
    accessToken: signToken({ sub: user.id, sid: user.societyId, role: user.role, typ: 'access' }, config.accessTokenTtlSec),
    refreshToken: signToken({ sub: user.id, typ: 'refresh', jti: newId() }, config.refreshTokenTtlSec),
    expiresIn: config.accessTokenTtlSec,
  }
}

function revoke(refreshToken) {
  try {
    const payload = verifyToken(refreshToken, 'refresh')
    insert('revoked-tokens', { jti: payload.jti, revokedAt: nowIso(), expiresAt: new Date(payload.exp * 1000).toISOString() })
  } catch {
    // Already invalid — nothing to revoke.
  }
}

const PASSWORD_RULE = { type: 'string', required: true, min: 8, max: 128 }

export const router = createRouter()

router.post(
  '/login',
  handle((req, res) => {
    const { identifier, password } = validate(req.body, {
      identifier: { type: 'string', required: true, max: 120 },
      password: { type: 'string', required: true, max: 128 },
    })
    const key = identifier.toLowerCase()
    const user = findOne('users', (row) => row.email?.toLowerCase() === key || row.phone === identifier)

    if (!user || user.password !== password) {
      if (user) {
        audit(actorOf(user, req), 'auth.login_failed', 'user', user.id)
        save()
      }
      throw unauthorized('Invalid credentials')
    }
    if (user.status !== 'active') throw forbidden('This account is not active. Contact the society office.')

    user.lastLoginAt = nowIso()
    audit(actorOf(user, req), 'auth.login', 'user', user.id)
    save()
    sendData(res, { ...issueTokens(user), user: authUserView(user) })
  }),
)

router.post(
  '/refresh',
  handle((req, res) => {
    const { refreshToken } = validate(req.body, { refreshToken: { type: 'string', required: true, max: 4096 } })
    const payload = verifyToken(refreshToken, 'refresh')
    if (table('revoked-tokens').some((row) => row.jti === payload.jti)) throw unauthorized('Refresh token revoked')

    const user = findById('users', payload.sub)
    if (!user || user.status !== 'active') throw unauthorized('Account is not active')

    revoke(refreshToken) // rotation: each refresh token works once
    save()
    sendData(res, { ...issueTokens(user), user: authUserView(user) })
  }),
)

router.post(
  '/forgot-password',
  handle((req, res) => {
    const { identifier } = validate(req.body, { identifier: { type: 'string', required: true, max: 120 } })
    const key = identifier.toLowerCase()
    const user = findOne('users', (row) => row.email?.toLowerCase() === key || row.phone === identifier)
    if (user) {
      const token = newId()
      insert('password-resets', { id: newId(), userId: user.id, token, expiresAt: addMinutes(nowIso(), 30), usedAt: null, createdAt: nowIso() })
      save()
      console.log(`[mock-api] password reset token for ${user.email ?? user.phone}: ${token}`)
    }
    // Same response whether or not the account exists (no account enumeration).
    sendData(res, { message: 'If the account exists, reset instructions have been sent.' }, 202)
  }),
)

router.post(
  '/reset-password',
  handle((req, res) => {
    const { token, password } = validate(req.body, { token: { type: 'string', required: true }, password: PASSWORD_RULE })
    const reset = findOne('password-resets', (row) => row.token === token && !row.usedAt && Date.parse(row.expiresAt) > Date.now())
    if (!reset) throw unprocessable('Reset link is invalid or has expired')
    const user = findById('users', reset.userId)
    user.password = password
    reset.usedAt = nowIso()
    audit(actorOf(user, req), 'auth.password_reset', 'user', user.id)
    save()
    sendEmpty(res)
  }),
)

router.post(
  '/accept-invite',
  handle((req, res) => {
    const { token, password } = validate(req.body, { token: { type: 'string', required: true }, password: PASSWORD_RULE })
    const user = findOne('users', (row) => row.status === 'invited' && row.inviteToken === token)
    if (!user) throw unprocessable('Invitation is invalid or has already been used')
    Object.assign(user, { password, status: 'active', inviteToken: null, activatedAt: nowIso(), updatedAt: nowIso() })
    audit(actorOf(user, req), 'user.activated', 'user', user.id)
    save()
    sendData(res, { ...issueTokens(user), user: authUserView(user) })
  }),
)

router.get(
  '/me',
  authenticate,
  handle((req, res) => sendData(res, authUserView(findById('users', req.user.id)))),
)

router.post(
  '/logout',
  authenticate,
  handle((req, res) => {
    if (typeof req.body?.refreshToken === 'string') revoke(req.body.refreshToken)
    audit(req.user, 'auth.logout', 'user', req.user.id)
    save()
    sendEmpty(res)
  }),
)

router.post(
  '/change-password',
  authenticate,
  handle((req, res) => {
    const { currentPassword, newPassword } = validate(req.body, {
      currentPassword: { type: 'string', required: true, max: 128 },
      newPassword: PASSWORD_RULE,
    })
    const user = findById('users', req.user.id)
    if (user.password !== currentPassword) {
      throw unprocessable('Validation failed', [{ field: 'currentPassword', message: 'is incorrect' }])
    }
    user.password = newPassword
    user.updatedAt = nowIso()
    audit(req.user, 'auth.password_changed', 'user', user.id)
    save()
    sendEmpty(res)
  }),
)

import { findById } from '../core/db.js'
import { forbidden, unauthorized } from '../core/http.js'
import { buildAuthContext, canAny } from './context.js'
import { verifyToken } from './token.js'

export function authenticate(req, _res, next) {
  const [scheme, token] = (req.get('authorization') ?? '').split(' ')
  if (scheme !== 'Bearer' || !token) return next(unauthorized())

  try {
    const payload = verifyToken(token, 'access')
    const user = findById('users', payload.sub)
    if (!user || user.status !== 'active') throw unauthorized('Account is not active')
    req.user = { ...buildAuthContext(user), ip: req.ip }
    next()
  } catch (error) {
    next(error)
  }
}

/** Passes when the caller holds ANY of the listed permissions. '*' = any signed-in user. */
export const authorize =
  (...permissions) =>
  (req, _res, next) => {
    const list = permissions.flat()
    if (list.includes('*') || canAny(req.user, list)) return next()
    next(forbidden())
  }

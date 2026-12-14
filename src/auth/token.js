import { unauthorized } from '../core/http.js'

/**
 * JWT-shaped tokens so the frontend can decode `exp` exactly like it will with
 * the real API. The signature is fake: never reuse this outside the mock.
 */
const SIGNATURE = 'mock-signature'
const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url')

export function signToken(claims, ttlSeconds) {
  const iat = Math.floor(Date.now() / 1000)
  return [encode({ alg: 'HS256', typ: 'JWT' }), encode({ ...claims, iat, exp: iat + ttlSeconds }), SIGNATURE].join('.')
}

export function verifyToken(token, expectedType) {
  const parts = String(token ?? '').split('.')
  if (parts.length !== 3 || parts[2] !== SIGNATURE) throw unauthorized('Invalid token')

  let payload
  try {
    payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'))
  } catch {
    throw unauthorized('Invalid token')
  }

  if (payload.typ !== expectedType) throw unauthorized('Invalid token type')
  if (typeof payload.exp !== 'number' || payload.exp * 1000 < Date.now()) throw unauthorized('Token expired')
  return payload
}

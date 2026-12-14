import { findById } from './db.js'
import { unprocessable } from './http.js'

/**
 * Minimal schema validator. Unknown fields are dropped (whitelist), mirroring
 * NestJS `ValidationPipe({ whitelist: true })`.
 *
 * Rule shape: { type, required, default, min, max, values, ref, of, shape }
 * Types: string | text | enum | number | integer | boolean | date | datetime |
 *        time | email | phone | id | array | object | any
 */
const INVALID = Symbol('invalid')
const DATE = /^\d{4}-\d{2}-\d{2}$/
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const PHONE = /^\+?[0-9]{7,15}$/

const normalize = (rule) => (typeof rule === 'string' ? { type: rule } : rule)

export function validate(input, schema, { partial = false } = {}) {
  const errors = []
  const source = input && typeof input === 'object' && !Array.isArray(input) ? input : {}
  const output = validateObject('', source, schema, partial, errors)
  if (errors.length) throw unprocessable('Validation failed', errors)
  return output
}

function validateObject(prefix, input, schema, partial, errors) {
  const output = {}
  for (const [key, rawRule] of Object.entries(schema)) {
    const rule = normalize(rawRule)
    const field = prefix ? `${prefix}.${key}` : key
    const value = input[key]

    if (value === undefined) {
      if (partial) continue
      if (rule.required) errors.push({ field, message: 'is required' })
      else if (rule.default !== undefined) {
        output[key] = typeof rule.default === 'function' ? rule.default() : structuredClone(rule.default)
      }
      continue
    }

    const isBlankString = typeof value === 'string' && value.trim() === ''
    if (value === null || (isBlankString && !['string', 'text'].includes(rule.type))) {
      if (rule.required) errors.push({ field, message: 'is required' })
      else output[key] = null
      continue
    }
    if (rule.required && isBlankString) {
      errors.push({ field, message: 'is required' })
      continue
    }

    const cleaned = validateValue(field, value, rule, partial, errors)
    if (cleaned !== INVALID) output[key] = cleaned
  }
  return output
}

function validateValue(field, value, rule, partial, errors) {
  const fail = (message) => {
    errors.push({ field, message })
    return INVALID
  }

  switch (rule.type) {
    case 'string':
    case 'text': {
      if (typeof value !== 'string') return fail('must be a string')
      const trimmed = value.trim()
      const max = rule.max ?? (rule.type === 'text' ? 5000 : 255)
      if (rule.min && trimmed.length < rule.min) return fail(`must be at least ${rule.min} characters`)
      if (trimmed.length > max) return fail(`must be at most ${max} characters`)
      return trimmed
    }
    case 'enum':
      if (!rule.values.includes(value)) return fail(`must be one of: ${rule.values.join(', ')}`)
      return value
    case 'number':
    case 'integer':
      if (typeof value !== 'number' || !Number.isFinite(value)) return fail('must be a number')
      if (rule.type === 'integer' && !Number.isInteger(value)) return fail('must be an integer')
      if (rule.min !== undefined && value < rule.min) return fail(`must be at least ${rule.min}`)
      if (rule.max !== undefined && value > rule.max) return fail(`must be at most ${rule.max}`)
      return value
    case 'boolean':
      if (typeof value !== 'boolean') return fail('must be a boolean')
      return value
    case 'date':
      if (typeof value !== 'string' || !DATE.test(value) || Number.isNaN(Date.parse(value))) {
        return fail('must be a date (YYYY-MM-DD)')
      }
      return value
    case 'datetime':
      if (typeof value !== 'string' || Number.isNaN(Date.parse(value))) {
        return fail('must be an ISO 8601 date-time')
      }
      return new Date(value).toISOString()
    case 'time':
      if (typeof value !== 'string' || !TIME.test(value)) return fail('must be a time (HH:mm)')
      return value
    case 'email':
      if (typeof value !== 'string' || !EMAIL.test(value.trim())) return fail('must be a valid email')
      return value.trim().toLowerCase()
    case 'phone':
      if (typeof value !== 'string' || !PHONE.test(value.trim())) return fail('must be a valid phone number')
      return value.trim()
    case 'id':
      if (typeof value !== 'string' || value.length === 0) return fail('must be an id')
      if (rule.ref && !findById(rule.ref, value)) return fail('does not reference an existing record')
      return value
    case 'array': {
      if (!Array.isArray(value)) return fail('must be an array')
      if (rule.min !== undefined && value.length < rule.min) return fail(`must contain at least ${rule.min} item(s)`)
      if (rule.max !== undefined && value.length > rule.max) return fail(`must contain at most ${rule.max} item(s)`)
      if (!rule.of) return value
      const itemRule = normalize(rule.of)
      const items = value.map((item, index) =>
        validateValue(`${field}[${index}]`, item, itemRule, partial, errors),
      )
      return items.includes(INVALID) ? INVALID : rule.unique ? [...new Set(items)] : items
    }
    case 'object': {
      if (!value || typeof value !== 'object' || Array.isArray(value)) return fail('must be an object')
      if (!rule.shape) return value
      const before = errors.length
      const nested = validateObject(field, value, rule.shape, partial, errors)
      return errors.length > before ? INVALID : nested
    }
    case 'any':
      return value
    default:
      throw new Error(`Unknown validation type "${rule.type}" for ${field}`)
  }
}

import { config } from '../config.js'
import { societyOffset } from '../domain/society.js'
import { badRequest } from './http.js'
import { MINUTE_MS } from './time.js'

/**
 * Backend-neutral list query contract (what the real API must also accept):
 *   page, limit            1-based pagination (limit ≤ 100)
 *   sort                   field or -field for descending
 *   search                 case-insensitive text search over the resource's search fields
 *   <filter>=a,b           equality filter; comma list = OR; only whitelisted fields
 *   from, to               ISO date/date-time range over the resource's date field;
 *                          a date-only value (YYYY-MM-DD) means that day in society local time
 */
export function getPath(record, path) {
  return path.split('.').reduce((value, key) => (value == null ? undefined : value[key]), record)
}

const toList = (raw) =>
  []
    .concat(raw)
    .flatMap((value) => String(value).split(','))
    .map((value) => value.trim())
    .filter(Boolean)

function compare(a, b) {
  if (a == null && b == null) return 0
  if (a == null) return 1
  if (b == null) return -1
  if (typeof a === 'number' && typeof b === 'number') return a - b
  return String(a).localeCompare(String(b), undefined, { numeric: true })
}

/** Epoch ms for a date or date-time. A date-only value is a local day, shifted by the society offset. */
function boundary(value, endOfDay, offsetMinutes) {
  const text = String(value)
  const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(text)
  const iso = dateOnly ? `${text}T${endOfDay ? '23:59:59.999' : '00:00:00.000'}Z` : text
  const time = Date.parse(iso)
  if (Number.isNaN(time)) throw badRequest(`Invalid date "${text}"`)
  return dateOnly ? time - offsetMinutes * MINUTE_MS : time
}

export function applyFilters(rows, query, def, context) {
  let result = rows

  for (const field of def.filters ?? []) {
    const raw = query[field]
    if (raw === undefined || raw === '') continue
    const values = toList(raw)
    result = result.filter((row) => {
      const value = getPath(row, field)
      if (Array.isArray(value)) return value.some((item) => values.includes(String(item)))
      return values.includes(String(value))
    })
  }

  for (const [name, predicate] of Object.entries(def.customFilters ?? {})) {
    const raw = query[name]
    if (raw === undefined || raw === '') continue
    result = result.filter((row) => predicate(row, String(raw), context))
  }

  const dateField = def.dateField ?? 'createdAt'
  const offset = context?.user?.societyId ? societyOffset(context.user.societyId) : 0
  if (query.from) {
    const from = boundary(query.from, false, offset)
    result = result.filter((row) => row[dateField] && boundary(row[dateField], false, offset) >= from)
  }
  if (query.to) {
    const to = boundary(query.to, true, offset)
    result = result.filter((row) => row[dateField] && boundary(row[dateField], false, offset) <= to)
  }

  const search = typeof query.search === 'string' ? query.search.trim().toLowerCase() : ''
  if (search) {
    result = result.filter((row) => {
      const haystack = [
        ...(def.search ?? []).map((field) => getPath(row, field)),
        def.searchText?.(row),
      ]
      return haystack.some((value) => value != null && String(value).toLowerCase().includes(search))
    })
  }

  return result
}

export function sortRows(rows, sortParam) {
  if (!sortParam) return rows
  const descending = sortParam.startsWith('-')
  const field = descending ? sortParam.slice(1) : sortParam
  return [...rows].sort((a, b) => {
    const result = compare(getPath(a, field), getPath(b, field))
    return descending ? -result : result
  })
}

export function paginate(rows, query) {
  const { defaultLimit, maxLimit } = config.pagination
  const limit = Math.min(Math.max(Number.parseInt(query.limit, 10) || defaultLimit, 1), maxLimit)
  const page = Math.max(Number.parseInt(query.page, 10) || 1, 1)
  const total = rows.length
  return {
    data: rows.slice((page - 1) * limit, page * limit),
    meta: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) },
  }
}

export function runQuery(rows, query, def, context) {
  const filtered = applyFilters(rows, query, def, context)
  const sorted = sortRows(filtered, query.sort || def.defaultSort || '-createdAt')
  return paginate(sorted, query)
}

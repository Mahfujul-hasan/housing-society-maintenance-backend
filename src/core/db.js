/**
 * Thin data-access layer over json-server's lowdb instance.
 * Handlers mutate rows in memory and call `save()` once per request.
 */
let db = null

export function initDb(lowdb) {
  db = lowdb
}

function state() {
  if (!db) throw new Error('Database is not initialised')
  return db.getState()
}

export function table(name) {
  const root = state()
  if (!Array.isArray(root[name])) root[name] = []
  return root[name]
}

export function findById(name, id) {
  if (!id) return null
  return table(name).find((row) => row.id === id) ?? null
}

export function findOne(name, predicate) {
  return table(name).find(predicate) ?? null
}

export function filter(name, predicate) {
  return table(name).filter(predicate)
}

export function insert(name, record) {
  table(name).push(record)
  return record
}

export function removeById(name, id) {
  const rows = table(name)
  const index = rows.findIndex((row) => row.id === id)
  if (index >= 0) rows.splice(index, 1)
  return index >= 0
}

export function removeWhere(name, predicate) {
  const rows = table(name)
  const kept = rows.filter((row) => !predicate(row))
  rows.splice(0, rows.length, ...kept)
}

export function nextSequence(key) {
  const root = state()
  root.counters ??= {}
  root.counters[key] = (root.counters[key] ?? 0) + 1
  return root.counters[key]
}

export function save() {
  db.write()
}

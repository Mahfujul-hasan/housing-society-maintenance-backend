import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { buildCommunication } from './build-communication.js'
import { buildOperations } from './build-operations.js'
import { buildOrganisation } from './build-organisation.js'
import { buildPeople } from './build-people.js'
import { buildWorkforce } from './build-workforce.js'
import { assignReferences, createContext } from './context.js'
import { DEMO_PASSWORD } from './build-people.js'

const REFERENCES = [
  ['complaints', 'CMP', 'complaint'],
  ['work-orders', 'WO', 'work_order'],
  ['incidents', 'INC', 'incident'],
  ['leave-requests', 'LV', 'leave_request'],
]

/** Notifications carry the human reference so the UI can render "CMP-2026-00012 was accepted". */
function attachReferenceNumbers(ctx) {
  const lookup = new Map()
  for (const [collection, , entityType] of REFERENCES) {
    for (const row of ctx.db[collection]) lookup.set(`${entityType}:${row.id}`, row.referenceNo)
  }
  for (const notification of ctx.db.notifications) {
    const referenceNo = lookup.get(`${notification.entityType}:${notification.entityId}`)
    if (referenceNo) notification.params = { referenceNo, ...notification.params }
  }
  const complaints = new Map(ctx.db.complaints.map((row) => [row.id, row]))
  for (const notification of ctx.db.notifications) {
    const targetId = notification.params.targetId
    if (targetId) {
      const { targetId: _drop, ...params } = notification.params
      notification.params = { ...params, targetReferenceNo: complaints.get(targetId)?.referenceNo ?? null }
    }
  }
}

/** Keep each collection in chronological order, like a real append-only store. */
function sortCollections(ctx) {
  for (const [name, rows] of Object.entries(ctx.db)) {
    if (!Array.isArray(rows) || !rows.length || !rows[0].createdAt) continue
    rows.sort((a, b) => a.createdAt.localeCompare(b.createdAt))
  }
}

export function buildDatabase() {
  const ctx = createContext()
  buildOrganisation(ctx)
  buildPeople(ctx)
  buildWorkforce(ctx)
  buildOperations(ctx)
  buildCommunication(ctx)
  for (const [collection, prefix] of REFERENCES) assignReferences(ctx, collection, prefix)
  attachReferenceNumbers(ctx)
  sortCollections(ctx)
  return ctx.db
}

export function seedDatabase(file) {
  const db = buildDatabase()
  fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true })
  fs.writeFileSync(file, JSON.stringify(db, null, 2))

  const counts = Object.entries(db)
    .filter(([, rows]) => Array.isArray(rows) && rows.length)
    .map(([name, rows]) => `${name}: ${rows.length}`)
  console.log(`[seed] wrote ${file}`)
  console.log(`[seed] ${counts.join(' · ')}`)
  console.log(`[seed] demo logins use password "${DEMO_PASSWORD}" (admin@society.test, supervisor@…, staff@…, security@…, tenant@…, owner@…, committee@…)`)
  return db
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
if (isMain) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
  try {
    process.loadEnvFile(path.join(root, '.env'))
  } catch {
    // .env is optional
  }
  seedDatabase(path.resolve(root, process.env.DB_FILE ?? 'db.json'))
}

/**
 * End-to-end smoke test against a throwaway copy of the mock API.
 * Seeds a temp database, boots the server on its own port, walks the main
 * complaint → work order → verification flow and checks RBAC boundaries.
 *
 *   pnpm smoke
 */
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const port = Number(process.env.SMOKE_PORT ?? 4100)
const base = `http://localhost:${port}/api/v1`
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hsm-smoke-'))
const dbFile = path.join(tempDir, 'db.json')

let passed = 0
const failures = []

function check(name, condition, detail = '') {
  if (condition) {
    passed += 1
    console.log(`  ✓ ${name}`)
  } else {
    failures.push(name)
    console.log(`  ✗ ${name}${detail ? ` — ${detail}` : ''}`)
  }
}

async function call(method, url, { token, body, headers = {} } = {}) {
  const response = await fetch(`${base}${url}`, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const text = await response.text()
  let json = null
  try {
    json = text ? JSON.parse(text) : null
  } catch {
    json = text
  }
  return { status: response.status, body: json }
}

async function waitForServer(child) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (child.exitCode !== null) throw new Error(`server exited with code ${child.exitCode}`)
    try {
      const response = await fetch(`${base}/health`)
      if (response.ok) return
    } catch {
      // not up yet
    }
    await new Promise((resolve) => setTimeout(resolve, 150))
  }
  throw new Error('server did not start in time')
}

async function login(email) {
  const response = await call('POST', '/auth/login', { body: { identifier: email, password: 'password123' } })
  if (response.status !== 200) throw new Error(`login failed for ${email}: ${response.status} ${JSON.stringify(response.body)}`)
  return response.body.data
}

async function run() {
  console.log('\nAuth')
  const roles = ['admin', 'supervisor', 'staff', 'security', 'tenant', 'owner', 'committee']
  const sessions = {}
  for (const role of roles) sessions[role] = await login(`${role}@society.test`)
  check('every demo role can log in', roles.every((role) => sessions[role].accessToken))
  const t = Object.fromEntries(roles.map((role) => [role, sessions[role].accessToken]))

  const me = await call('GET', '/auth/me', { token: t.tenant })
  check('GET /auth/me returns permissions', me.status === 200 && me.body.data.permissions.includes('complaint.create'))
  check('tenant has no admin permissions', !me.body.data.permissions.includes('complaint.assign'))

  const wrong = await call('POST', '/auth/login', { body: { identifier: 'admin@society.test', password: 'nope' } })
  check('bad password → 401 with error envelope', wrong.status === 401 && wrong.body.statusCode === 401 && wrong.body.message)

  const refreshed = await call('POST', '/auth/refresh', { body: { refreshToken: sessions.owner.refreshToken } })
  const reused = await call('POST', '/auth/refresh', { body: { refreshToken: sessions.owner.refreshToken } })
  check('refresh rotates tokens', refreshed.status === 200 && refreshed.body.data.accessToken)
  check('reused refresh token → 401', reused.status === 401)

  const noToken = await call('GET', '/complaints')
  check('no token → 401', noToken.status === 401)

  const db = JSON.parse(fs.readFileSync(dbFile, 'utf8'))
  const lighting = db['complaint-categories'].find((row) => row.code === 'lighting')
  const road = db.locations.find((row) => row.code === 'R01')
  const staffUser = db.users.find((row) => row.email === 'staff@society.test')

  console.log('\nComplaint → work order → verification')
  const idempotencyKey = `smoke-${Date.now()}`
  const payload = { title: 'Streetlight flickering on Road 01', description: 'Light keeps switching on and off all night.', categoryId: lighting.id, locationId: road.id }
  const created = await call('POST', '/complaints', { token: t.tenant, body: payload, headers: { 'idempotency-key': idempotencyKey } })
  const replay = await call('POST', '/complaints', { token: t.tenant, body: payload, headers: { 'idempotency-key': idempotencyKey } })
  const complaint = created.body?.data
  check('tenant creates complaint', created.status === 201 && complaint?.status === 'submitted' && /^CMP-\d{4}-\d{5}$/.test(complaint.referenceNo), JSON.stringify(created.body))
  check('same Idempotency-Key replays the same record', replay.body?.data?.id === complaint?.id)
  check('server computes SLA due dates', Boolean(complaint?.responseDueAt && complaint?.resolutionDueAt))

  const invalid = await call('POST', '/complaints', { token: t.tenant, body: { title: 'x' } })
  check('validation error → 422 with field details', invalid.status === 422 && Array.isArray(invalid.body.details) && invalid.body.details.some((row) => row.field === 'description'))

  const ownerView = await call('GET', `/complaints/${complaint.id}`, { token: t.owner })
  check("another resident cannot see the complaint → 404", ownerView.status === 404)

  const step = async (token, action, body = {}) => call('POST', `/complaints/${complaint.id}/${action}`, { token, body })
  const review = await step(t.supervisor, 'start-review')
  check('supervisor starts review', review.status === 200 && review.body.data.status === 'under_review', JSON.stringify(review.body))
  const accept = await step(t.supervisor, 'accept', { priority: 'high', priorityReason: 'Safety risk at night' })
  check('supervisor accepts with priority change', accept.status === 200 && accept.body.data.priority === 'high')
  const tenantForbidden = await step(t.tenant, 'accept')
  check('tenant cannot accept → 403', tenantForbidden.status === 403)

  const converted = await step(t.supervisor, 'convert-to-work-order', { scope: 'Replace the faulty ballast and test the light.', assigneeId: staffUser.id, checklist: [{ label: 'Isolate power', required: true }, { label: 'Replace ballast', required: true }, { label: 'Photo of the lit lamp', required: false }] })
  const workOrderId = converted.body?.data?.workOrder?.id
  check('supervisor converts to work order', converted.status === 201 && workOrderId && converted.body.data.complaint.status === 'assigned', JSON.stringify(converted.body))

  const mine = await call('GET', '/work-orders?mine=true&status=assigned&limit=100', { token: t.staff })
  check('staff sees it under mine=true', mine.status === 200 && mine.body.data.some((row) => row.id === workOrderId))
  const wo = (action, body = {}) => call('POST', `/work-orders/${workOrderId}/${action}`, { token: t.staff, body })
  check('staff accepts', (await wo('accept')).status === 200)
  check('staff starts', (await wo('start')).body?.data?.status === 'in_progress')
  const afterStart = await call('GET', `/complaints/${complaint.id}`, { token: t.tenant })
  check('complaint follows to in_progress', afterStart.body.data.status === 'in_progress')

  const early = await wo('submit', { summary: 'Done already' })
  const detail = await call('GET', `/work-orders/${workOrderId}`, { token: t.staff })
  const requiredItems = detail.body.data.checklist.filter((item) => item.required)
  check('submit blocked while required checklist items are open', requiredItems.length === 2 && [409, 422].includes(early.status), `items ${requiredItems.length}, status ${early.status}`)
  for (const item of detail.body.data.checklist) {
    await call('PATCH', `/work-orders/${workOrderId}/checklist/${item.id}`, { token: t.staff, body: { done: true } })
  }
  const submitted = await wo('submit', { summary: 'Ballast replaced, light tested for 15 minutes.', timeSpentMinutes: 45 })
  check('staff submits completion', submitted.status === 200 && submitted.body.data.status === 'submitted', JSON.stringify(submitted.body))
  const resolved = await call('GET', `/complaints/${complaint.id}`, { token: t.tenant })
  check('complaint becomes resolved', resolved.body.data.status === 'resolved')

  const staffVerify = await call('POST', `/work-orders/${workOrderId}/verify`, { token: t.staff, body: { result: 'approved' } })
  check('staff cannot verify own work → 403', staffVerify.status === 403)
  const verified = await call('POST', `/work-orders/${workOrderId}/verify`, { token: t.supervisor, body: { result: 'approved', comment: 'Checked on site.' } })
  check('supervisor verifies', verified.status === 200 && verified.body.data.status === 'closed', JSON.stringify(verified.body))
  const closed = await call('GET', `/complaints/${complaint.id}`, { token: t.tenant })
  check('complaint closes after verification', closed.body.data.status === 'closed' && closed.body.data.allowedActions.includes('give_feedback'), JSON.stringify(closed.body.data.allowedActions))
  const feedback = await step(t.tenant, 'feedback', { rating: 5, comment: 'Quick fix, thank you.' })
  check('tenant leaves feedback', feedback.status === 200 && feedback.body.data.feedback?.rating === 5)

  const timeline = await call('GET', `/complaints/${complaint.id}/timeline`, { token: t.tenant })
  check('timeline is visible to reporter', timeline.status === 200 && timeline.body.data.length >= 5)
  const internalLeak = timeline.body.data.some((row) => row.visibility === 'internal')
  check('reporter never sees internal events', !internalLeak)

  const notifications = await call('GET', '/notifications?unread=true', { token: t.tenant })
  check('tenant got notifications with type codes', notifications.status === 200 && notifications.body.data.some((row) => row.entityId === complaint.id && row.type.startsWith('complaint.')))

  console.log('\nLists, RBAC and other modules')
  const list = await call('GET', '/complaints?page=2&limit=5&sort=-createdAt&status=closed,rejected', { token: t.admin })
  check('list envelope with meta', list.status === 200 && list.body.data.length === 5 && list.body.meta.page === 2 && list.body.meta.totalPages >= 2)
  check('comma filter = OR', list.body.data.every((row) => ['closed', 'rejected'].includes(row.status)))
  const tenantList = await call('GET', '/complaints?limit=100', { token: t.tenant })
  check('tenant list only has own complaints', tenantList.body.data.every((row) => row.reporter?.id === sessions.tenant.user.id))
  check('tenant cannot list users → 403', (await call('GET', '/users', { token: t.tenant })).status === 403)
  check('staff cannot create announcements → 403', (await call('POST', '/announcements', { token: t.staff, body: { title: 'Hi', body: 'Hello there', audience: { type: 'everyone' } } })).status === 403)
  check('committee is read-only on complaints', (await call('POST', `/complaints/${complaint.id}/reopen`, { token: t.committee, body: { reason: 'Testing access' } })).status === 403)

  console.log('\nDashboard (one endpoint, permission-driven sections)')
  const expected = {
    admin: { has: ['complaints', 'workOrders', 'verificationQueue', 'incidents', 'patrols', 'team', 'leaveApprovals', 'staffMessages', 'maintenance', 'performance', 'announcements'], not: ['myTasks', 'myDuty', 'myComplaints', 'properties'], scope: 'society' },
    supervisor: { has: ['complaints', 'workOrders', 'verificationQueue', 'team', 'leaveApprovals', 'myDuty', 'myTasks', 'myLeave', 'performance'], not: ['myComplaints', 'properties'], scope: 'zone' },
    staff: { has: ['myDuty', 'myTasks', 'myLeave', 'announcements', 'emergencyContacts'], not: ['complaints', 'workOrders', 'team', 'performance', 'incidents'], scope: 'self' },
    security: { has: ['myDuty', 'incidents', 'patrols', 'myComplaints', 'myLeave'], not: ['complaints', 'workOrders', 'myTasks', 'team'], scope: 'self' },
    tenant: { has: ['myComplaints', 'properties', 'announcements'], not: ['complaints', 'incidents', 'myDuty', 'myTasks', 'team'], scope: 'self' },
    owner: { has: ['myComplaints', 'properties', 'announcements'], not: ['complaints', 'myDuty'], scope: 'self' },
    committee: { has: ['complaints', 'workOrders', 'incidents', 'maintenance', 'performance'], not: ['verificationQueue', 'leaveApprovals', 'myTasks', 'myDuty'], scope: 'society' },
  }
  const summaries = {}
  for (const [role, rule] of Object.entries(expected)) {
    const response = await call('GET', '/dashboard/summary', { token: t[role] })
    const sections = response.body?.data?.sections ?? {}
    summaries[role] = sections
    const missing = rule.has.filter((key) => !sections[key])
    const extra = rule.not.filter((key) => sections[key])
    check(`${role} dashboard sections`, response.status === 200 && !missing.length && !extra.length && response.body.data.scope.level === rule.scope, `missing ${missing} · unexpected ${extra} · scope ${response.body?.data?.scope?.level}`)
  }

  const adminOpen = summaries.admin.complaints.tiles.find((row) => row.key === 'in_progress').count
  const supervisorOpen = summaries.supervisor.complaints.tiles.find((row) => row.key === 'in_progress').count
  check('same section, narrower scope for supervisor', supervisorOpen < adminOpen)
  check('owner sees tenant-shared complaints tile', summaries.owner.myComplaints.tiles.some((row) => row.key === 'shared_with_me'))
  check('tenant has no shared tile', !summaries.tenant.myComplaints.tiles.some((row) => row.key === 'shared_with_me'))

  const subset = await call('GET', '/dashboard/summary?sections=myTasks,complaints', { token: t.staff })
  check('?sections= returns only requested + allowed', JSON.stringify(Object.keys(subset.body.data.sections)) === '["myTasks"]')

  // Every tile is a deep link: GET /<resource>?<filters> must return exactly `count` records.
  // Chart breakdowns and series carry the same shape and the same promise (API_CONTRACT §5.1).
  const DEEP_LINKED = ['tiles', 'byPriority', 'bySeverity', 'trend', 'dueByDay']
  const mismatches = []
  let tiles = 0
  for (const [role, sections] of Object.entries(summaries)) {
    for (const [sectionKey, section] of Object.entries(sections)) {
      for (const item of DEEP_LINKED.flatMap((field) => section[field] ?? [])) {
        tiles += 1
        const resource = item.resource ?? section.resource
        const query = new URLSearchParams({ ...item.filters, limit: '1' })
        const response = await call('GET', `/${resource}?${query}`, { token: t[role] })
        const total = response.body?.meta?.total
        if (response.status !== 200 || total !== item.count) mismatches.push(`${role}.${sectionKey}.${item.key}: tile ${item.count} vs list ${total ?? response.status}`)
      }
    }
  }
  check(`all ${tiles} dashboard tiles and chart points match their list totals`, mismatches.length === 0, mismatches.slice(0, 6).join(' | '))

  // A composition chart is only honest if its slices sum to the whole they claim.
  const byPriority = summaries.admin.complaints.byPriority
  const openComplaints = await call('GET', `/complaints?status=${byPriority[0].filters.status}&limit=1`, { token: t.admin })
  const priorityTotal = byPriority.reduce((sum, row) => sum + row.count, 0)
  check('complaints byPriority sums to the open total', priorityTotal === openComplaints.body?.meta?.total, `${priorityTotal} vs ${openComplaints.body?.meta?.total}`)
  const openIncidents = await call('GET', '/incidents?open=true&limit=1', { token: t.admin })
  const severityTotal = summaries.admin.incidents.bySeverity.reduce((sum, row) => sum + row.count, 0)
  check('incidents bySeverity sums to the open total', severityTotal === openIncidents.body?.meta?.total, `${severityTotal} vs ${openIncidents.body?.meta?.total}`)

  const duties = await call('GET', '/rosters/my-duties', { token: t.staff })
  check('staff sees published duties', duties.status === 200 && Array.isArray(duties.body.data))
  const today = await call('GET', '/attendance/today', { token: t.staff })
  check('attendance today', today.status === 200)
  const incidents = await call('GET', '/incidents', { token: t.security })
  check('security lists incidents', incidents.status === 200 && incidents.body.data.length > 0)
  const announcements = await call('GET', '/announcements', { token: t.tenant })
  check('tenant sees live announcements only', announcements.status === 200 && announcements.body.data.every((row) => row.status === 'published'))

  const report = await fetch(`${base}/reports/complaints?groupBy=category&format=csv`, { headers: { authorization: `Bearer ${t.admin}` } })
  const csv = await report.text()
  check('CSV report export', report.status === 200 && (report.headers.get('content-type') ?? '').includes('text/csv') && csv.includes('category'))

  const preferences = await call('PATCH', '/me/preferences', { token: t.tenant, body: { palette: 'charcoal-emerald', mode: 'dark' } })
  check('preferences save palette + mode', preferences.status === 200 && preferences.body.data.palette === 'charcoal-emerald')
  const badPalette = await call('PATCH', '/me/preferences', { token: t.tenant, body: { palette: 'neon' } })
  check('unknown palette → 422', badPalette.status === 422)
}

const child = spawn(process.execPath, ['server.js'], {
  cwd: root,
  env: { ...process.env, PORT: String(port), DB_FILE: dbFile, JOBS_INTERVAL_MS: '0', LOG_REQUESTS: 'false', MOCK_DELAY_MS: '0' },
  stdio: ['ignore', 'pipe', 'pipe'],
})
let serverLog = ''
child.stdout.on('data', (chunk) => (serverLog += chunk))
child.stderr.on('data', (chunk) => (serverLog += chunk))

try {
  await waitForServer(child)
  await run()
} catch (error) {
  failures.push(`crashed: ${error.message}`)
  console.error(error)
  console.error(serverLog.slice(-3000))
} finally {
  child.kill()
  fs.rmSync(tempDir, { recursive: true, force: true })
}

console.log(`\n${passed} passed, ${failures.length} failed`)
if (failures.length) {
  console.log(failures.map((name) => `  - ${name}`).join('\n'))
  process.exitCode = 1
}

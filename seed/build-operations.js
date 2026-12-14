import { localToIso } from '../src/core/time.js'
import { targetEscalationLevel } from '../src/domain/jobs.js'
import { advanceDue } from '../src/domain/maintenance.js'
import { DEFAULT_SOCIETY_SETTINGS } from '../src/domain/society.js'

const MINUTE = 60_000
const DAY = 86_400_000

const CHECKLISTS = {
  road: ['Cordon off the area', 'Repair the surface', 'Clear debris and reopen'],
  drainage: ['Clear the blockage', 'Check water flow', 'Replace damaged cover if needed'],
  lighting: ['Isolate power', 'Replace faulty part', 'Test the light'],
  water: ['Shut the supply valve', 'Repair leak / replace part', 'Check pressure after repair'],
  waste: ['Collect waste', 'Clean and sanitise the area'],
  security: ['Inspect the reported point', 'Fix or secure the access point'],
  parks: ['Make the area safe', 'Repair or remove the damaged item'],
  facilities: ['Inspect the facility', 'Carry out the repair', 'Test before handover'],
  other: ['Inspect the issue', 'Resolve and report back'],
}

const TITLES = {
  road: ['Pothole near the entrance of {road}', 'Broken footpath tiles on {road}', 'Manhole cover loose on {road}', 'Speed breaker damaged on {road}'],
  drainage: ['Drain blocked on {road}', 'Water logging after rain on {road}', 'Bad smell from drain near {unit}', 'ড্রেন উপচে পানি রাস্তায় আসছে'],
  lighting: ['Streetlight not working on {road}', 'Exposed wire on lamp post at {road}', 'Corridor light out in Block {block}', 'সড়কবাতি জ্বলছে না'],
  water: ['Low water pressure in {unit}', 'Pipe leaking in stairwell of Block {block}', 'No water supply since morning in {unit}', 'পানির লাইনে লিক হচ্ছে'],
  waste: ['Garbage not collected near {road}', 'Overflowing bin on {road}', 'Stairs not cleaned in Block {block}'],
  security: ['Boundary wall light off near {road}', 'North gate latch broken', 'Unknown people loitering near {road} at night'],
  parks: ['Swing broken in the playground', 'Fallen branch blocking path in Central Park', 'Grass overgrown in Lake View Park'],
  facilities: ['Community hall fan not working', 'Lift making noise in Block {block}', 'Water tank lid cracked on Block {block} roof'],
  other: ['Stray dogs near {road}', 'Mosquito breeding in stagnant water near {road}', 'Noise from construction work late at night'],
}

const DESCRIPTIONS = [
  'Noticed this in the morning. It is getting worse and is a risk for children and elderly residents.',
  'This has been like this for two days. Please send someone to check.',
  'Several neighbours have mentioned the same problem. Please fix it soon.',
  'গতকাল থেকে সমস্যাটি হচ্ছে, দয়া করে দ্রুত ব্যবস্থা নিন।',
  'It happens mostly in the evening. Photos can be shared if needed.',
]

const REJECTION_REASONS = [
  'This is inside the flat and is the owner’s responsibility, not a common-area issue.',
  'Inspection found no issue at the reported spot. Please report again with a photo if it recurs.',
  'This request is outside the society’s maintenance scope.',
]

const FEEDBACK = ['Quick and clean work, thanks.', 'Fixed, but took longer than expected.', 'সমস্যা সমাধান হয়েছে, ধন্যবাদ।', null, 'Good job by the team.']

const PRIORITY_PACE = { emergency: 0.12, high: 0.4, medium: 1, low: 1.6 }

/** Which location a complaint of each category is usually raised against. */
function placeFor(ctx, category, property) {
  const { location, roads, block } = ctx.ref
  const ownRoad = roads.find((road) => road.id === property?.roadLocationId) ?? ctx.rng.pick(roads)
  const pick = {
    road: () => ({ locationId: ownRoad.id }),
    drainage: () => (ctx.rng.chance(0.5) ? { propertyId: property?.id ?? null, locationId: property ? null : ownRoad.id } : { locationId: ctx.rng.chance(0.3) ? location['DRN-MAIN'] : ownRoad.id }),
    lighting: () => (ctx.rng.chance(0.35) && property ? { propertyId: property.id } : { locationId: ownRoad.id }),
    water: () => (property ? { propertyId: property.id } : { locationId: ctx.rng.pick([location['PUMP-R1'], location['PUMP-R2']]) }),
    waste: () => ({ locationId: ctx.rng.chance(0.4) ? location['WASTE-01'] : ownRoad.id }),
    security: () => ({ locationId: ctx.rng.pick([location['GATE-MAIN'], location['GATE-N'], ownRoad.id]) }),
    parks: () => ({ locationId: ctx.rng.pick([location['PARK-C'], location['PARK-L'], location['PLAY-01']]) }),
    facilities: () => (ctx.rng.chance(0.5) ? { locationId: location.HALL } : { blockId: property?.blockId ?? block.A }),
    other: () => ({ locationId: ownRoad.id }),
  }[category]()
  return { propertyId: null, locationId: null, blockId: null, ...pick }
}

function fillTitle(ctx, template, place, property) {
  const road = ctx.db.locations.find((row) => row.id === place.locationId && row.type === 'road') ?? ctx.rng.pick(ctx.ref.roads)
  const blockCode = ctx.db.blocks.find((row) => row.id === (place.blockId ?? property?.blockId))?.code ?? 'A'
  return template.replace('{road}', road.name).replace('{unit}', property?.unitCode ?? 'A-1A').replace('{block}', blockCode)
}

function chooseAssignee(ctx, categoryCode, blockId, override) {
  if (override) return override
  const departmentCode = ctx.ref.categoryRecord[categoryCode].departmentCode
  const members = ctx.ref.staffByDepartment[departmentCode === 'security' ? 'civil' : departmentCode]
  if (categoryCode === 'lighting' && ctx.rng.chance(0.4)) return ctx.ref.users.staff
  const profiles = ctx.db['staff-profiles']
  const inZone = members.filter((user) => {
    const zones = profiles.find((row) => row.userId === user.id)?.zoneIds ?? []
    return !zones.length || zones.includes(blockId)
  })
  return ctx.rng.pick(inZone.length ? inZone : members)
}

function makeWorkOrder(ctx, data) {
  return ctx.add('work-orders', {
    id: ctx.id(), societyId: ctx.ref.societyId, referenceNo: null, complaintId: null, maintenancePlanId: null, incidentId: null,
    parentWorkOrderId: null, assetId: null, requiredSkillId: null, teamId: null, materials: [], safetyNotes: null, attachments: [],
    pause: null, completion: null, verification: null, verificationHistory: [], returnCount: 0,
    assignedAt: null, acceptedAt: null, startedAt: null, submittedAt: null, closedAt: null, cancelledAt: null, cancelReason: null,
    overdueNotifiedAt: null, dueSoonNotifiedAt: null, ...data,
  })
}

function woUpdate(ctx, workOrder, actorId, type, at, note = null, metadata = null) {
  ctx.add('work-order-updates', { id: ctx.id(), societyId: ctx.ref.societyId, workOrderId: workOrder.id, type, note, attachments: [], metadata, actorId, createdAt: at })
}

const checklistOf = (ctx, labels, doneCount, doneBy, doneAt) =>
  labels.map((label, index) => ({
    id: ctx.id(), label, labelBn: null, required: true, readingUnit: null, done: index < doneCount,
    reading: null, note: null, doneAt: index < doneCount ? doneAt : null, doneBy: index < doneCount ? doneBy : null,
  }))

/**
 * Plays a complaint forward to `final`, writing the complaint, its timeline,
 * comments, the linked work order and its updates with consistent timestamps.
 */
function simulateComplaint(ctx, spec) {
  const { rng } = ctx
  const category = ctx.ref.categoryRecord[spec.category]
  const property = spec.property ?? null
  const place = spec.place ?? placeFor(ctx, spec.category, property)
  const blockId = place.blockId ?? property?.blockId ?? ctx.db.locations.find((row) => row.id === place.locationId)?.blockId ?? null
  const supervisorId = ctx.db.blocks.find((row) => row.id === blockId)?.supervisorId ?? ctx.ref.users.supervisor.id
  const admin = ctx.ref.users.admin
  const reviewer = rng.chance(0.6) ? admin : ctx.db.users.find((user) => user.id === supervisorId)
  const priority = spec.priority ?? (spec.isEmergency ? 'emergency' : rng.weighted([[category.defaultPriority, 6], ['medium', 3], ['low', 2], ['high', 1]]))
  const pace = PRIORITY_PACE[priority]
  const created = spec.createdMs
  const duplicateTarget = spec.final === 'duplicate'
    ? ctx.db.complaints.find((row) => row.categoryId === category.id && Date.parse(row.createdAt) < created && !row.duplicateOfId && row.status !== 'rejected')
    : null
  if (spec.final === 'duplicate' && !duplicateTarget) spec.final = 'closed'

  const steps = { created }
  const order = ['review', 'accept', 'assign', 'woAccept', 'start', 'submit', 'verify']
  const ranges = { review: [10, 240], accept: [10, 120], assign: [10, 180], woAccept: [15, 180], start: [20, 240], submit: [40, 600], verify: [60, 1200] }
  let cursor = created
  for (const step of order) {
    cursor += rng.int(...ranges[step]) * pace * MINUTE
    steps[step] = cursor
  }
  const lastNeeded = {
    submitted: 'created', under_review: 'review', need_information: 'accept', accepted: 'accept', rejected: 'accept', duplicate: 'accept',
    assigned: 'assign', in_progress: 'start', resolved: 'submit', closed: 'verify', reopened: 'verify',
  }[spec.final]
  const reopenGap = spec.final === 'reopened' ? rng.int(60, 1440) * MINUTE : 0
  const finalMs = steps[lastNeeded] + reopenGap
  const limit = ctx.now - 2 * MINUTE
  if (finalMs > limit) {
    const factor = (limit - created) / Math.max(finalMs - created, 1)
    for (const step of order) steps[step] = created + (steps[step] - created) * factor
  }
  const at = (step) => ctx.iso(steps[step])

  const sla = ctx.ref.sla[priority]
  const complaint = ctx.add('complaints', {
    id: ctx.id(), societyId: ctx.ref.societyId, referenceNo: null, title: spec.title, description: spec.description ?? rng.pick(DESCRIPTIONS),
    categoryId: category.id, propertyId: place.propertyId, locationId: place.locationId, blockId,
    locationDetail: spec.locationDetail ?? null, priority, suggestedPriority: spec.isEmergency ? 'emergency' : null,
    isEmergency: Boolean(spec.isEmergency), shareWithOwner: Boolean(spec.shareWithOwner), preferredVisitTime: rng.chance(0.3) ? 'After 5 pm' : null,
    attachments: [], source: spec.source ?? 'resident', reporterId: spec.reporter.id, status: 'submitted',
    assigneeId: null, teamId: null, supervisorId, workOrderIds: [], duplicateOfId: null, linkedComplaintIds: [],
    rejectionReason: null, closureReason: null, resolutionNote: null, firstResponseAt: null, resolvedAt: null, closedAt: null,
    reopenCount: 0, escalationLevel: 0, escalatedAt: null, feedback: null,
    responseDueAt: ctx.iso(created + sla.responseMinutes * MINUTE), resolutionDueAt: ctx.iso(created + sla.resolutionMinutes * MINUTE),
    statusChangedAt: at('created'), createdAt: at('created'), updatedAt: at('created'), createdBy: spec.reporter.id,
  })

  const event = (type, iso, actor, extra = {}) =>
    ctx.add('complaint-events', { id: ctx.id(), societyId: ctx.ref.societyId, complaintId: complaint.id, type, fromStatus: null, toStatus: null, actorId: actor?.id ?? null, note: null, visibility: 'public', metadata: null, createdAt: iso, ...extra })
  const comment = (author, body, iso, visibility = 'public') => {
    const row = ctx.add('complaint-comments', { id: ctx.id(), societyId: ctx.ref.societyId, complaintId: complaint.id, authorId: author.id, body, attachments: [], visibility, createdAt: iso })
    event('comment', iso, author, { visibility, metadata: { commentId: row.id } })
  }
  const move = (to, iso, actor, note = null, visibility = 'public') => {
    event('status_changed', iso, actor, { fromStatus: complaint.status, toStatus: to, note, visibility })
    complaint.status = to
    complaint.statusChangedAt = iso
    complaint.updatedAt = iso
    if (!complaint.firstResponseAt && actor.id !== complaint.reporterId) complaint.firstResponseAt = iso
  }
  const tell = (type, iso, params = {}) => ctx.notify(complaint.reporterId, type, { params: { title: complaint.title, ...params }, entityType: 'complaint', entityId: complaint.id, at: iso })

  event('created', at('created'), spec.reporter, { toStatus: 'submitted' })
  tell('complaint.received', at('created'))
  ctx.notify(admin.id, complaint.isEmergency ? 'complaint.emergency' : 'complaint.new', { params: { title: complaint.title }, entityType: 'complaint', entityId: complaint.id, at: at('created'), priority: complaint.isEmergency ? 'critical' : 'normal' })
  if (spec.final === 'submitted') return complaint

  move('under_review', at('review'), reviewer)
  if (spec.final === 'under_review') return complaint

  const detour = spec.final === 'need_information' || (['closed', 'in_progress', 'resolved'].includes(spec.final) && rng.chance(0.12))
  if (detour) {
    const question = 'Could you share the exact spot (nearest unit or landmark) and a photo if possible?'
    const askAt = ctx.iso((steps.review + steps.accept) / 2)
    move('need_information', askAt, reviewer, question)
    comment(reviewer, question, askAt)
    tell('complaint.need_information', askAt)
    if (spec.final === 'need_information') return complaint
    const replyAt = ctx.iso(steps.accept - 2 * MINUTE)
    comment(spec.reporter, 'It is right in front of the staircase gate. Photo attached at the office.', replyAt)
    move('under_review', replyAt, spec.reporter)
  }

  if (spec.final === 'rejected') {
    const reason = rng.pick(REJECTION_REASONS)
    move('rejected', at('accept'), admin, reason)
    complaint.rejectionReason = reason
    tell('complaint.rejected', at('accept'), { reason })
    ctx.audit(admin, 'complaint.rejected', 'complaint', complaint.id, at('accept'), { reason })
    return complaint
  }
  if (spec.final === 'duplicate') {
    move('closed', at('accept'), reviewer, 'Duplicate of an existing complaint')
    Object.assign(complaint, { closureReason: 'duplicate', duplicateOfId: duplicateTarget.id, closedAt: at('accept') })
    duplicateTarget.linkedComplaintIds.push(complaint.id)
    tell('complaint.merged', at('accept'), { targetId: duplicateTarget.id })
    return complaint
  }

  move('accepted', at('accept'), reviewer)
  tell('complaint.accepted', at('accept'))
  if (spec.final === 'accepted') return complaint

  // ── Dispatch: work order ────────────────────────────────────────────────
  const assignee = chooseAssignee(ctx, spec.category, blockId, spec.assignee)
  const assigneeProfile = ctx.db['staff-profiles'].find((row) => row.userId === assignee.id)
  const workOrderStatus = {
    assigned: rng.chance(0.5) ? 'accepted' : 'assigned', in_progress: priority !== 'emergency' && rng.chance(0.15) ? 'paused' : 'in_progress',
    resolved: 'submitted', closed: 'closed', reopened: 'closed',
  }[spec.final]
  const labels = CHECKLISTS[spec.category]
  const finished = ['submitted', 'closed'].includes(workOrderStatus)
  const workOrder = makeWorkOrder(ctx, {
    title: complaint.title, scope: `Resolve reported issue: ${complaint.title}`, source: 'complaint', complaintId: complaint.id,
    locationId: complaint.locationId ?? ctx.db.properties.find((row) => row.id === complaint.propertyId)?.roadLocationId ?? null,
    blockId, priority, requiredSkillId: category.skillId, status: workOrderStatus, assigneeId: assignee.id,
    teamId: assigneeProfile?.teamId ?? null, supervisorId,
    dueAt: complaint.resolutionDueAt,
    checklist: checklistOf(ctx, labels, finished ? labels.length : workOrderStatus === 'in_progress' ? 1 : 0, assignee.id, ctx.iso(steps.start + 20 * MINUTE)),
    assignedAt: at('assign'), createdAt: at('assign'), updatedAt: at('assign'), createdBy: reviewer.id,
  })
  complaint.workOrderIds.push(workOrder.id)
  complaint.assigneeId = assignee.id
  complaint.teamId = workOrder.teamId
  move('assigned', at('assign'), reviewer)
  event('work_order_linked', at('assign'), reviewer, { visibility: 'internal', metadata: { workOrderId: workOrder.id } })
  woUpdate(ctx, workOrder, reviewer.id, 'created', at('assign'))
  tell('complaint.status_changed', at('assign'), { status: 'assigned' })
  ctx.notify(assignee.id, 'work_order.assigned', { params: { title: workOrder.title }, entityType: 'work_order', entityId: workOrder.id, at: at('assign'), priority: priority === 'emergency' ? 'critical' : 'important' })
  ctx.audit(reviewer, 'complaint.assigned', 'complaint', complaint.id, at('assign'))
  if (spec.final === 'assigned') {
    if (workOrderStatus === 'accepted') {
      workOrder.acceptedAt = at('woAccept')
      woUpdate(ctx, workOrder, assignee.id, 'accepted', at('woAccept'))
    }
    return complaint
  }

  workOrder.acceptedAt = at('woAccept')
  workOrder.startedAt = at('start')
  woUpdate(ctx, workOrder, assignee.id, 'accepted', at('woAccept'))
  woUpdate(ctx, workOrder, assignee.id, 'started', at('start'))
  move('in_progress', at('start'), assignee, `Work order started`)
  tell('complaint.status_changed', at('start'), { status: 'in_progress' })
  if (spec.final === 'in_progress') {
    if (workOrderStatus === 'paused') {
      const pausedAt = ctx.iso(ctx.clamp(steps.start + 45 * MINUTE))
      workOrder.pause = { reason: 'materials', note: 'Waiting for replacement part from the store.', at: pausedAt }
      woUpdate(ctx, workOrder, assignee.id, 'paused', pausedAt, workOrder.pause.note, { reason: 'materials' })
    } else if (rng.chance(0.5)) {
      comment(ctx.db.users.find((user) => user.id === supervisorId), 'Our team is on it and should finish today.', ctx.iso(ctx.clamp(steps.start + 30 * MINUTE)))
    }
    return complaint
  }

  const minutesSpent = Math.round((steps.submit - steps.start) / MINUTE)
  workOrder.submittedAt = at('submit')
  workOrder.completion = { summary: 'Issue fixed and area cleaned up.', timeSpentMinutes: minutesSpent, followUpNeeded: false, followUpNote: null, attachments: [], submittedAt: at('submit') }
  woUpdate(ctx, workOrder, assignee.id, 'submitted', at('submit'), workOrder.completion.summary)
  move('resolved', at('submit'), assignee, `Work order submitted`)
  complaint.resolvedAt = at('submit')
  ctx.notify(supervisorId, 'work_order.submitted', { params: { title: workOrder.title }, entityType: 'work_order', entityId: workOrder.id, at: at('submit'), priority: 'important' })
  tell('complaint.status_changed', at('submit'), { status: 'resolved' })
  if (spec.final === 'resolved') return complaint

  const verifier = ctx.db.users.find((user) => user.id === supervisorId)
  const verification = { result: 'approved', comment: null, verifiedBy: verifier.id, verifiedAt: at('verify') }
  Object.assign(workOrder, { verification, verificationHistory: [verification], closedAt: at('verify'), updatedAt: at('verify') })
  woUpdate(ctx, workOrder, verifier.id, 'verified', at('verify'))
  move('closed', at('verify'), verifier, 'Verified on site')
  Object.assign(complaint, { closedAt: at('verify'), closureReason: 'resolved' })
  tell('complaint.closed', at('verify'))
  ctx.audit(verifier, 'work_order.verified', 'work_order', workOrder.id, at('verify'))

  if (spec.final === 'reopened') {
    const reopenedAt = ctx.iso(ctx.clamp(steps.verify + reopenGap))
    move('reopened', reopenedAt, spec.reporter, 'The problem came back the next day.')
    complaint.reopenCount = 1
    complaint.resolvedAt = null
    complaint.resolutionDueAt = ctx.iso(Date.parse(reopenedAt) + sla.resolutionMinutes * MINUTE)
    ctx.notify(admin.id, 'complaint.reopened', { params: { title: complaint.title }, entityType: 'complaint', entityId: complaint.id, at: reopenedAt, priority: 'important' })
    ctx.audit(spec.reporter, 'complaint.reopened', 'complaint', complaint.id, reopenedAt, { reason: 'The problem came back the next day.' })
    return complaint
  }

  const giveFeedback = spec.feedback !== undefined ? spec.feedback : rng.chance(0.65)
  if (giveFeedback) {
    const rating = typeof spec.feedback === 'number' ? spec.feedback : rng.weighted([[5, 5], [4, 4], [3, 2], [2, 1]])
    const feedbackAt = ctx.iso(ctx.clamp(steps.verify + rng.int(30, 600) * MINUTE))
    complaint.feedback = { rating, comment: rng.pick(FEEDBACK), submittedAt: feedbackAt }
    event('feedback', feedbackAt, spec.reporter, { metadata: { rating } })
  }
  return complaint
}

function finalStatusFor(ctx, ageMinutes) {
  const hours = ageMinutes / 60
  if (hours < 6) return ctx.rng.weighted([['submitted', 45], ['under_review', 25], ['need_information', 10], ['accepted', 20]])
  if (hours < 48) return ctx.rng.weighted([['accepted', 10], ['assigned', 25], ['in_progress', 35], ['resolved', 15], ['need_information', 5], ['rejected', 5], ['under_review', 5]])
  if (hours < 24 * 7) return ctx.rng.weighted([['in_progress', 12], ['resolved', 15], ['closed', 58], ['rejected', 7], ['reopened', 3], ['assigned', 5]])
  return ctx.rng.weighted([['closed', 84], ['rejected', 7], ['duplicate', 5], ['in_progress', 2], ['reopened', 2]])
}

function buildComplaints(ctx) {
  const { rng, ref } = ctx
  const users = ref.users
  const H = 60
  const byUnit = (code) => ctx.db.properties.find((row) => row.unitCode === code)
  const specs = []

  const tenantHome = byUnit('A-1B')
  const ownerHome = byUnit('A-2A')
  const demo = (reporter, category, title, final, ageMinutes, extra = {}) =>
    specs.push({ reporter, category, title, final, createdMs: ctx.now - ageMinutes * MINUTE, ...extra })

  demo(users.tenant, 'water', 'Low water pressure in A-1B', 'submitted', 40, { property: tenantHome })
  demo(users.tenant, 'lighting', 'Corridor light out in Block A', 'need_information', 5 * H, { property: tenantHome, place: { propertyId: tenantHome.id, locationId: null, blockId: null } })
  demo(users.tenant, 'drainage', 'Bad smell from drain near A-1B', 'in_progress', 26 * H, { property: tenantHome, place: { propertyId: tenantHome.id, locationId: null, blockId: null }, shareWithOwner: true })
  demo(users.tenant, 'waste', 'Garbage not collected near Road 01', 'resolved', 60 * H, { property: tenantHome, place: { propertyId: null, locationId: ref.location.R01, blockId: null } })
  demo(users.tenant, 'water', 'Pipe leaking in stairwell of Block A', 'closed', 6 * 24 * H, { property: tenantHome, feedback: false })
  demo(users.tenant, 'road', 'Pothole near the entrance of Road 01', 'closed', 15 * 24 * H, { property: tenantHome, place: { propertyId: null, locationId: ref.location.R01, blockId: null }, feedback: 5 })
  demo(users.tenant, 'other', 'Noise from construction work late at night', 'rejected', 9 * 24 * H, { property: tenantHome })
  demo(users.owner, 'lighting', 'Streetlight not working on Road 02', 'assigned', 9 * H, { property: ownerHome, place: { propertyId: null, locationId: ref.location.R02, blockId: null }, assignee: users.staff })
  demo(users.owner, 'parks', 'Swing broken in the playground', 'closed', 20 * 24 * H, { property: ownerHome, place: { propertyId: null, locationId: ref.location['PLAY-01'], blockId: null }, feedback: 4 })
  demo(users.owner, 'facilities', 'Community hall fan not working', 'reopened', 12 * 24 * H, { property: ownerHome, place: { propertyId: null, locationId: ref.location.HALL, blockId: null } })
  demo(users.security, 'security', 'North gate latch broken', 'in_progress', 3 * H, { source: 'security', priority: 'high', place: { propertyId: null, locationId: ref.location['GATE-N'], blockId: null } })
  demo(users.supervisor, 'road', 'Manhole cover loose on Road 03', 'accepted', 2 * H, { source: 'supervisor', priority: 'high', place: { propertyId: null, locationId: ref.location.R03, blockId: null } })
  demo(rng.pick(ref.residents.slice(2)), 'lighting', 'Exposed wire on lamp post at Road 04', 'in_progress', 50, { isEmergency: true, assignee: users.staff, place: { propertyId: null, locationId: ref.location.R04, blockId: null } })

  const reporters = ref.residents.slice(2)
  for (let index = 0; index < 135; index += 1) {
    const ageMinutes = Math.max(20, Math.round(60 * 24 * 60 * rng.next() ** 1.7))
    const reporter = rng.pick(reporters)
    const property = ref.memberProperty(reporter.id)
    const category = rng.weighted([['road', 10], ['drainage', 14], ['lighting', 16], ['water', 15], ['waste', 14], ['security', 6], ['parks', 8], ['facilities', 9], ['other', 5]])
    const place = placeFor(ctx, category, property)
    const isEmergency = ['lighting', 'drainage', 'security'].includes(category) && rng.chance(0.06)
    specs.push({ reporter, category, property, place, title: fillTitle(ctx, rng.pick(TITLES[category]), place, property), final: finalStatusFor(ctx, ageMinutes), createdMs: ctx.now - ageMinutes * MINUTE, isEmergency })
  }

  specs.sort((a, b) => a.createdMs - b.createdMs)
  for (const spec of specs) simulateComplaint(ctx, spec)

  const settings = DEFAULT_SOCIETY_SETTINGS
  for (const complaint of ctx.db.complaints) {
    if (['resolved', 'closed', 'rejected'].includes(complaint.status)) continue
    const level = targetEscalationLevel(complaint, settings, ctx.now)
    if (level > 0) Object.assign(complaint, { escalationLevel: level, escalatedAt: ctx.iso(Math.min(ctx.now - MINUTE, Date.parse(complaint.resolutionDueAt))) })
  }
}

const PLANS = [
  ['MP-STL', 'Weekly streetlight check', 'week', 1, 'electrical', null, 'R01', ['All lights working', 'No damaged poles', 'No exposed cables', 'Timer / photocell working'], 1],
  ['MP-PUMP1', 'Water pump 1 monthly service', 'month', 1, 'plumbing', 'PUMP-01', 'PUMP-R1', ['Check noise and vibration', 'Check for leakage', 'Record outlet pressure', 'Clean the strainer', 'Safety guard in place'], 3],
  ['MP-PUMP2', 'Water pump 2 monthly service', 'month', 1, 'plumbing', 'PUMP-02', 'PUMP-R2', ['Check noise and vibration', 'Check for leakage', 'Record outlet pressure', 'Clean the strainer', 'Safety guard in place'], 3],
  ['MP-GEN1', 'Main generator monthly run test', 'month', 1, 'electrical', 'GEN-01', 'GEN-ROOM', ['Run test for 15 minutes', 'Check oil level', 'Record fuel level', 'Record battery voltage', 'Update service log'], 3],
  ['MP-DRN', 'Drain network weekly cleaning', 'week', 1, 'drainage', null, 'DRN-MAIN', ['Clear blockages', 'Check water flow', 'Report damaged covers'], 1],
  ['MP-ROAD', 'Road and footpath monthly inspection', 'month', 1, 'civil', null, 'R05', ['Surface damage', 'Drain covers secure', 'Obstructions removed', 'Trip hazards marked'], 3],
  ['MP-PARK', 'Park and playground weekly safety check', 'week', 1, 'gardening', null, 'PARK-C', ['Play equipment safe', 'Branches trimmed', 'Area clean', 'Surface condition'], 1],
  ['MP-CCTV', 'CCTV system monthly check', 'month', 1, 'electrical', 'CCTV-01', 'GATE-MAIN', ['All cameras online', 'Recording retained 30 days', 'Lenses clean'], 3],
  ['MP-FIRE', 'Fire extinguisher quarterly inspection', 'month', 3, 'civil', 'FIRE-01', 'HALL', ['Pressure gauge in green', 'Seal intact', 'Expiry date valid', 'Mounted and accessible'], 5],
  ['MP-TRF', 'Substation transformer monthly inspection', 'month', 1, 'electrical', 'TRF-01', 'SUBST', ['Oil level and leaks', 'Temperature reading', 'Earthing connections', 'Area fenced and locked'], 3],
]

function buildMaintenance(ctx) {
  const { rng, ref } = ctx
  const admin = ref.users.admin
  const teamFor = { electrical: ref.team.electrical, plumbing: ref.team.plumbing, drainage: ref.team.drainage, civil: ref.team.civil, gardening: ref.team.gardening }

  for (const [code, name, unit, interval, departmentCode, assetCode, locationCode, items, leadDays] of PLANS) {
    const team = teamFor[departmentCode]
    const members = ref.staffByDepartment[departmentCode]
    const defaultAssignee = code === 'MP-STL' ? ref.users.staff : members[rng.int(0, members.length - 1)]
    const intervalDays = unit === 'week' ? 7 * interval : 30 * interval
    const anchor = localToIso(ctx.iso(ctx.now + rng.int(0, Math.max(1, intervalDays - 1)) * DAY).slice(0, 10), '10:00', ctx.offset)
    const location = ctx.db.locations.find((row) => row.id === ref.location[locationCode])
    const plan = ctx.add('maintenance-plans', {
      id: ctx.id(), societyId: ref.societyId, code, name, nameBn: null, description: `Scheduled maintenance: ${name}`,
      assetId: assetCode ? ref.asset[assetCode] : null, locationId: location.id, blockId: location.blockId,
      frequencyUnit: unit, frequencyInterval: interval,
      checklist: items.map((label) => ({ label, labelBn: null, required: true, readingUnit: /pressure|voltage|fuel|temperature/i.test(label) ? 'reading' : null })),
      teamId: team.id, defaultAssigneeId: defaultAssignee.id, leadDays, nextDueAt: anchor, priority: 'medium', escalateAfterHours: 24,
      isActive: true, lastGeneratedAt: null, lastCompletedAt: null,
      createdAt: ctx.iso(ctx.now - 120 * DAY), updatedAt: ctx.iso(ctx.now - 120 * DAY), createdBy: admin.id,
    })

    const occurrences = []
    for (let step = 1; ; step += 1) {
      const due = advanceDue(anchor, unit, -interval * step)
      if (Date.parse(due) < ctx.now - 60 * DAY) break
      occurrences.unshift(due)
    }
    const dueSoon = Date.parse(anchor) - leadDays * DAY <= ctx.now
    if (dueSoon) occurrences.push(anchor)

    occurrences.forEach((dueAt, index) => {
      const dueMs = Date.parse(dueAt)
      const createdMs = dueMs - leadDays * DAY
      const assignee = defaultAssignee
      const isLatestPast = index === occurrences.length - (dueSoon ? 2 : 1)
      let status = dueMs > ctx.now ? rng.weighted([['assigned', 2], ['accepted', 1]]) : 'closed'
      if (status === 'closed' && isLatestPast && rng.chance(0.3)) status = rng.pick(['assigned', 'in_progress'])
      const doneMs = Math.min(dueMs + rng.int(-20, 30) * 60 * MINUTE, ctx.now - 10 * MINUTE)
      const done = status === 'closed'
      const workOrder = makeWorkOrder(ctx, {
        title: name, scope: plan.description, source: 'preventive', maintenancePlanId: plan.id, locationId: plan.locationId,
        blockId: plan.blockId, assetId: plan.assetId, priority: 'medium', status, assigneeId: assignee.id, teamId: team.id,
        supervisorId: team.supervisorId, dueAt,
        checklist: checklistOf(ctx, items, done ? items.length : status === 'in_progress' ? 1 : 0, assignee.id, ctx.iso(doneMs - 20 * MINUTE)),
        assignedAt: ctx.iso(createdMs), acceptedAt: status === 'assigned' ? null : ctx.iso(Math.min(createdMs + 3 * 3_600_000, ctx.now - 30 * MINUTE)),
        startedAt: ['in_progress', 'closed'].includes(status) ? ctx.iso(doneMs - 90 * MINUTE) : null,
        submittedAt: done ? ctx.iso(doneMs) : null, closedAt: done ? ctx.iso(Math.min(doneMs + 4 * 3_600_000, ctx.now - 5 * MINUTE)) : null,
        createdAt: ctx.iso(createdMs), updatedAt: ctx.iso(done ? doneMs : createdMs), createdBy: null,
      })
      if (done) {
        workOrder.completion = { summary: 'Checklist completed, no defects found.', timeSpentMinutes: rng.int(30, 120), followUpNeeded: false, followUpNote: null, attachments: [], submittedAt: workOrder.submittedAt }
        workOrder.verification = { result: 'approved', comment: null, verifiedBy: team.supervisorId, verifiedAt: workOrder.closedAt }
        workOrder.verificationHistory = [workOrder.verification]
        plan.lastCompletedAt = workOrder.closedAt
      }
      woUpdate(ctx, workOrder, null, 'created', workOrder.createdAt)
      plan.lastGeneratedAt = workOrder.createdAt
    })
    plan.nextDueAt = dueSoon ? advanceDue(anchor, unit, interval) : anchor

    const asset = ctx.db.assets.find((row) => row.id === plan.assetId)
    if (asset) Object.assign(asset, { lastServiceAt: plan.lastCompletedAt, nextServiceAt: plan.nextDueAt })
  }
}

function buildDirectWorkOrders(ctx) {
  const { ref, rng } = ctx
  const admin = ref.users.admin
  const todayEvening = Date.parse(localToIso(ctx.today, '17:00', ctx.offset))
  const direct = [
    ['Replace faulty breaker in pump room 1', 'Breaker trips twice a day; replace with 32A MCB.', 'electrical', 'PUMP-R1', 'in_progress', ref.users.staff, todayEvening, 'direct'],
    ['Install two extra lights at the jogging track', 'Dark stretch near the lake end; install two LED fixtures.', 'electrical', 'JOG', 'accepted', ref.users.staff, todayEvening + DAY, 'direct'],
    ['Check earthing at Block C distribution board', 'Residents report mild shocks from the stair railing.', 'electrical', 'R05', 'assigned', ref.users.staff, todayEvening - 3 * 3_600_000, 'inspection'],
    ['Repaint zebra crossing at the main gate', 'Paint has faded; repaint during low-traffic hours.', 'civil', 'GATE-MAIN', 'unassigned', null, todayEvening + 3 * DAY, 'direct'],
    ['Trim trees along Road 10', 'Branches are touching the overhead cables.', 'gardening', 'R10', 'submitted', null, todayEvening - DAY, 'inspection'],
    ['Fix leaking tap in the community hall kitchen', 'Constant drip from the main sink tap.', 'plumbing', 'HALL', 'closed', null, todayEvening - 5 * DAY, 'direct'],
    ['Clear silt from Road 08 side drain', 'Silt build-up noticed during rain inspection.', 'drainage', 'R08', 'cancelled', null, todayEvening - 8 * DAY, 'inspection'],
  ]
  for (const [title, scope, departmentCode, locationCode, status, assigneeOverride, dueMs, source] of direct) {
    const assignee = assigneeOverride ?? (status === 'unassigned' ? null : rng.pick(ref.staffByDepartment[departmentCode]))
    const location = ctx.db.locations.find((row) => row.id === ref.location[locationCode])
    const supervisorId = ctx.db.blocks.find((row) => row.id === location.blockId)?.supervisorId ?? ref.users.supervisor.id
    const createdMs = Math.min(dueMs - 2 * DAY, ctx.now - 4 * 3_600_000)
    const labels = ['Inspect and isolate', 'Complete the work', 'Clean up the site']
    const done = ['submitted', 'closed'].includes(status)
    const workOrder = makeWorkOrder(ctx, {
      title, scope, source, locationId: location.id, blockId: location.blockId, priority: rng.pick(['medium', 'high', 'medium']),
      requiredSkillId: ref.skill[departmentCode === 'civil' ? 'general_maintenance' : departmentCode === 'drainage' ? 'drainage' : departmentCode], status,
      assigneeId: assignee?.id ?? null, supervisorId, dueAt: ctx.iso(dueMs),
      checklist: checklistOf(ctx, labels, done ? 3 : status === 'in_progress' ? 1 : 0, assignee?.id ?? null, ctx.iso(ctx.now - 30 * MINUTE)),
      materials: departmentCode === 'electrical' ? [{ name: 'MCB 32A', quantity: 1, unit: 'pcs' }, { name: 'Cable 2.5 mm²', quantity: 10, unit: 'm' }] : [],
      safetyNotes: departmentCode === 'electrical' ? 'Isolate supply and use insulated gloves.' : null,
      assignedAt: assignee ? ctx.iso(createdMs) : null, acceptedAt: ['accepted', 'in_progress', 'submitted', 'closed'].includes(status) ? ctx.iso(createdMs + 3_600_000) : null,
      startedAt: ['in_progress', 'submitted', 'closed'].includes(status) ? ctx.iso(createdMs + 2 * 3_600_000) : null,
      submittedAt: done ? ctx.iso(createdMs + 6 * 3_600_000) : null, closedAt: status === 'closed' ? ctx.iso(createdMs + 20 * 3_600_000) : null,
      cancelledAt: status === 'cancelled' ? ctx.iso(createdMs + 5 * 3_600_000) : null, cancelReason: status === 'cancelled' ? 'Handled during the weekly drain cleaning.' : null,
      createdAt: ctx.iso(createdMs), updatedAt: ctx.iso(createdMs + 3_600_000), createdBy: admin.id,
    })
    if (done) workOrder.completion = { summary: 'Work completed as scoped.', timeSpentMinutes: 150, followUpNeeded: false, followUpNote: null, attachments: [], submittedAt: workOrder.submittedAt }
    if (status === 'closed') {
      workOrder.verification = { result: 'approved', comment: null, verifiedBy: supervisorId, verifiedAt: workOrder.closedAt }
      workOrder.verificationHistory = [workOrder.verification]
    }
    woUpdate(ctx, workOrder, admin.id, 'created', workOrder.createdAt)
    if (assignee) ctx.notify(assignee.id, 'work_order.assigned', { params: { title }, entityType: 'work_order', entityId: workOrder.id, at: workOrder.createdAt, priority: 'important' })
  }

  // A verification that sent work back once, to demonstrate rework history.
  const reworked = ctx.db['work-orders'].find((row) => row.source === 'complaint' && row.status === 'closed' && Date.parse(row.closedAt) - Date.parse(row.submittedAt) > 4 * 3_600_000)
  if (reworked) {
    const returnedAt = ctx.iso((Date.parse(reworked.submittedAt) + Date.parse(reworked.closedAt)) / 2)
    reworked.verificationHistory.unshift({ result: 'returned', comment: 'Debris left on site; please clean up.', verifiedBy: reworked.supervisorId, verifiedAt: returnedAt })
    reworked.returnCount = 1
    woUpdate(ctx, reworked, reworked.supervisorId, 'returned', returnedAt, 'Debris left on site; please clean up.')
  }
}

export function buildOperations(ctx) {
  buildMaintenance(ctx)
  buildComplaints(ctx)
  buildDirectWorkOrders(ctx)
}

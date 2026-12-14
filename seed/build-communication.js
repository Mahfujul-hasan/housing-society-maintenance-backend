const MINUTE = 60_000
const HOUR = 3_600_000
const DAY = 86_400_000

function stamp(ctx, ms, createdBy = null) {
  const iso = ctx.iso(ms)
  return { createdAt: iso, updatedAt: iso, createdBy }
}

/** Mirrors audienceIncludes() in the announcements module, against seed data. */
function audienceUsers(ctx, audience) {
  const profiles = new Map(ctx.db['staff-profiles'].map((row) => [row.userId, row]))
  const blocksOf = (userId) =>
    ctx.db.memberships.filter((row) => row.userId === userId && row.status === 'active').map((row) => ctx.db.properties.find((p) => p.id === row.propertyId)?.blockId)
  const workforce = ['supervisor', 'staff', 'security']
  const residents = ['tenant', 'owner']
  return ctx.db.users.filter((user) => {
    if (user.status !== 'active') return false
    const ids = audience.ids ?? []
    const profile = profiles.get(user.id)
    switch (audience.type) {
      case 'everyone': return true
      case 'all_staff': return workforce.includes(user.role)
      case 'all_residents': return residents.includes(user.role)
      case 'roles': return ids.includes(user.role)
      case 'teams': return Boolean(profile?.teamId) && ids.includes(profile.teamId)
      case 'blocks': return [...(profile?.zoneIds ?? []), ...blocksOf(user.id)].some((id) => ids.includes(id))
      case 'users': return ids.includes(user.id)
      default: return false
    }
  })
}

function buildAnnouncements(ctx) {
  const { ref, rng } = ctx
  const admin = ref.users.admin
  const list = [
    {
      title: 'Water supply interruption on Saturday', titleBn: 'শনিবার পানি সরবরাহ বন্ধ থাকবে',
      body: 'Water supply to Blocks A–C will be off from 10:00 to 14:00 on Saturday for pump maintenance. Please store water in advance.',
      bodyBn: 'পাম্প রক্ষণাবেক্ষণের জন্য শনিবার সকাল ১০টা থেকে দুপুর ২টা পর্যন্ত ব্লক এ–সি তে পানি সরবরাহ বন্ধ থাকবে। আগে থেকে পানি সংরক্ষণ করুন।',
      audience: { type: 'blocks', ids: [ref.block.A, ref.block.B, ref.block.C] }, priority: 'important', requiresAck: true, publishedDaysAgo: 1, expiresInDays: 3,
    },
    {
      title: 'Annual general meeting – 20 December', titleBn: 'বার্ষিক সাধারণ সভা – ২০ ডিসেম্বর',
      body: 'The AGM will be held at the Community Hall at 17:00. Agenda: annual report, budget for next year, committee election.',
      bodyBn: 'কমিউনিটি হলে বিকাল ৫টায় বার্ষিক সাধারণ সভা অনুষ্ঠিত হবে। আলোচ্যসূচি: বার্ষিক প্রতিবেদন, আগামী বছরের বাজেট, কমিটি নির্বাচন।',
      audience: { type: 'all_residents', ids: [] }, priority: 'normal', requiresAck: false, publishedDaysAgo: 4, expiresInDays: 12,
    },
    {
      title: 'Mosquito fogging this week', titleBn: 'এই সপ্তাহে মশার ওষুধ ছিটানো হবে',
      body: 'Fogging will be done every evening from 18:00 to 19:00 across all roads. Please keep windows closed during that time.',
      bodyBn: 'প্রতিদিন সন্ধ্যা ৬টা থেকে ৭টা পর্যন্ত সব রাস্তায় মশার ওষুধ ছিটানো হবে। এ সময় জানালা বন্ধ রাখুন।',
      audience: { type: 'everyone', ids: [] }, priority: 'normal', requiresAck: false, publishedDaysAgo: 2, expiresInDays: 5,
    },
    {
      title: 'New duty roster published', titleBn: 'নতুন ডিউটি রোস্টার প্রকাশিত',
      body: 'This week’s roster is live. Check “My duties” and report conflicts to your supervisor before Thursday.',
      bodyBn: 'এই সপ্তাহের রোস্টার প্রকাশিত হয়েছে। “আমার ডিউটি” দেখুন এবং বৃহস্পতিবারের আগে সমস্যা থাকলে সুপারভাইজারকে জানান।',
      audience: { type: 'all_staff', ids: [] }, priority: 'important', requiresAck: true, publishedDaysAgo: 3, expiresInDays: 4,
    },
    {
      title: 'Safety briefing for electrical team', titleBn: 'বৈদ্যুতিক দলের জন্য নিরাপত্তা ব্রিফিং',
      body: 'Mandatory safety briefing on Sunday at 09:00 in the generator room. Bring your gloves and testers.',
      bodyBn: null,
      audience: { type: 'teams', ids: [ref.team.electrical.id] }, priority: 'important', requiresAck: true, publishedDaysAgo: 0.3, expiresInDays: 4,
    },
    {
      title: 'Heavy rain alert', titleBn: 'ভারী বৃষ্টির সতর্কতা',
      body: 'Heavy rain is expected tonight. Avoid parking near the central drain line and report waterlogging immediately.',
      bodyBn: 'আজ রাতে ভারী বৃষ্টির সম্ভাবনা। কেন্দ্রীয় ড্রেন লাইনের পাশে গাড়ি পার্ক করবেন না এবং জলাবদ্ধতা হলে সাথে সাথে জানান।',
      audience: { type: 'everyone', ids: [] }, priority: 'emergency', requiresAck: false, publishedDaysAgo: 20, expiresInDays: -19,
    },
    {
      title: 'Garbage collection time changed', titleBn: 'ময়লা সংগ্রহের সময় পরিবর্তন',
      body: 'From next month, waste collection starts at 07:00 instead of 08:00.',
      bodyBn: 'আগামী মাস থেকে ময়লা সংগ্রহ সকাল ৮টার বদলে ৭টায় শুরু হবে।',
      audience: { type: 'all_residents', ids: [] }, priority: 'normal', requiresAck: false, publishedDaysAgo: 35, expiresInDays: null, archived: true,
    },
    {
      title: 'Victory Day programme (draft)', titleBn: 'বিজয় দিবস অনুষ্ঠান (খসড়া)',
      body: 'Flag hoisting at 08:00 followed by a children’s art competition in Central Park.',
      bodyBn: 'সকাল ৮টায় পতাকা উত্তোলন, এরপর কেন্দ্রীয় পার্কে শিশুদের চিত্রাঙ্কন প্রতিযোগিতা।',
      audience: { type: 'everyone', ids: [] }, priority: 'normal', requiresAck: false, draft: true,
    },
  ]

  for (const item of list) {
    const { publishedDaysAgo, expiresInDays, archived, draft, ...fields } = item
    const publishedMs = draft ? null : ctx.now - publishedDaysAgo * DAY
    const createdMs = draft ? ctx.now - 2 * HOUR : publishedMs - rng.int(1, 6) * HOUR
    const announcement = ctx.add('announcements', {
      id: ctx.id(), societyId: ref.societyId, ...fields, attachments: [],
      status: draft ? 'draft' : archived ? 'archived' : 'published',
      publishedAt: draft ? null : ctx.iso(publishedMs), publishedBy: draft ? null : admin.id,
      effectiveAt: draft ? null : ctx.iso(publishedMs),
      expiresAt: expiresInDays == null || draft ? null : ctx.iso(ctx.now + expiresInDays * DAY),
      ...stamp(ctx, createdMs, admin.id),
      updatedAt: ctx.iso(archived ? ctx.now - 5 * DAY : publishedMs ?? createdMs),
    })
    if (draft) continue

    ctx.audit(admin, 'announcement.published', 'announcement', announcement.id, announcement.publishedAt)
    const recipients = audienceUsers(ctx, announcement.audience).filter((user) => user.id !== admin.id)
    for (const user of recipients) {
      ctx.notify(user.id, announcement.priority === 'emergency' ? 'announcement.emergency' : 'announcement.published', {
        params: { title: announcement.title, titleBn: announcement.titleBn }, entityType: 'announcement', entityId: announcement.id,
        at: announcement.publishedAt, priority: announcement.priority === 'emergency' ? 'critical' : announcement.priority,
      })
      if (announcement.requiresAck && rng.chance(0.55) && user.id !== ref.users.tenant.id && user.id !== ref.users.staff.id) {
        ctx.add('announcement-acks', {
          id: ctx.id(), societyId: ref.societyId, announcementId: announcement.id, userId: user.id,
          acknowledgedAt: ctx.iso(ctx.clamp(publishedMs + rng.int(10, 600) * MINUTE)),
        })
      }
    }
  }
}

function buildIncidents(ctx) {
  const { ref, rng } = ctx
  const guard = ref.users.security
  const guards = ref.staffByDepartment.security
  const admin = ref.users.admin
  const supervisor = ref.users.supervisor
  const list = [
    ['electrical_hazard', 'emergency', 'Sparking from streetlight junction box', 'Sparks and burning smell from the junction box at the corner of Road 04.', 'R04', 'stabilized', 0.08, guard],
    ['suspicious_activity', 'medium', 'Unknown vehicle parked near North Gate', 'A private car has been parked outside the North Gate since 01:00 with two people inside.', 'GATE-N', 'responding', 0.2, guard],
    ['flooding', 'high', 'Water entering ground floor of Block E', 'Rainwater overflowing from the road drain into the Block E lobby.', 'R09', 'reported', 0.03, rng.pick(guards)],
    ['medical', 'high', 'Elderly resident fell near Lake View Park', 'Resident slipped on the wet path; conscious, ambulance called.', 'PARK-L', 'closed', 3, guard],
    ['fire', 'emergency', 'Smoke from generator room', 'Thick smoke from the generator exhaust; generator shut down and extinguisher used.', 'GEN-ROOM', 'closed', 11, rng.pick(guards)],
    ['security_threat', 'high', 'Boundary wall breached behind Block F', 'Part of the boundary wall collapsed; outsiders using it as a shortcut.', 'R12', 'closed', 18, guard],
    ['structural', 'medium', 'Crack in Block C water tank wall', 'Visible crack with slow seepage on the roof tank wall.', 'R05', 'acknowledged', 1.2, rng.pick(guards)],
    ['other', 'low', 'Stray dog pack near the playground', 'A group of stray dogs is chasing children near the playground in the evenings.', 'PLAY-01', 'closed', 26, guard],
  ]
  const steps = ['reported', 'acknowledged', 'responding', 'stabilized', 'closed']

  for (const [type, severity, title, description, locationCode, status, daysAgo, reporter] of list) {
    const location = ctx.db.locations.find((row) => row.id === ref.location[locationCode])
    const createdMs = ctx.now - daysAgo * DAY
    const responder = location.blockId ? ctx.db.users.find((user) => user.id === ctx.db.blocks.find((b) => b.id === location.blockId)?.supervisorId) ?? supervisor : supervisor
    const span = Math.min(daysAgo * DAY * 0.8, severity === 'emergency' ? 3 * HOUR : 20 * HOUR)
    const at = (fraction) => ctx.iso(ctx.clamp(createdMs + span * fraction))
    const reached = steps.indexOf(status)
    const updates = []
    const update = (fraction, actor, kind, note, riskLevel = null) => updates.push({ id: ctx.id(), at: at(fraction), actorId: actor.id, type: kind, note, riskLevel })

    if (reached >= 1) update(0.05, responder, 'acknowledged', null)
    if (reached >= 2) {
      update(0.15, guard, 'arrival', 'Reached the spot and cordoned off the area.', severity === 'emergency' ? 'high' : 'medium')
      update(0.3, responder, 'action', 'Maintenance team informed; area secured.', 'medium')
    }
    if (reached >= 3) update(0.5, responder, 'stabilized', 'Immediate risk removed.', 'low')

    const incident = ctx.add('incidents', {
      id: ctx.id(), societyId: ref.societyId, referenceNo: null, type, severity, title, description,
      locationId: location.id, blockId: location.blockId, locationDetail: null, attachments: [], reporterId: reporter.id, status,
      acknowledgedBy: reached >= 1 ? responder.id : null, acknowledgedAt: reached >= 1 ? at(0.05) : null, updates, workOrderIds: [],
      closureSummary: status === 'closed' ? 'Situation resolved and the area is safe. Follow-up work completed.' : null,
      reviewNotes: status === 'closed' && rng.chance(0.5) ? 'Add this spot to the weekly patrol checklist.' : null,
      closedBy: status === 'closed' ? admin.id : null, closedAt: status === 'closed' ? at(1) : null,
      ...stamp(ctx, createdMs, reporter.id), updatedAt: updates.at(-1)?.at ?? ctx.iso(createdMs),
    })

    const recipients = [admin.id, responder.id, ...ctx.db.users.filter((user) => user.role === 'security' && user.status === 'active').map((user) => user.id)]
    for (const userId of new Set(recipients)) {
      if (userId === reporter.id) continue
      ctx.notify(userId, severity === 'emergency' ? 'incident.emergency' : 'incident.reported', {
        params: { title, type }, entityType: 'incident', entityId: incident.id, at: incident.createdAt, priority: severity === 'emergency' ? 'critical' : 'important',
      })
    }
    ctx.audit(reporter, 'incident.reported', 'incident', incident.id, incident.createdAt, { metadata: { severity } })
    if (reached >= 1) ctx.notify(reporter.id, 'incident.acknowledged', { params: {}, entityType: 'incident', entityId: incident.id, at: incident.acknowledgedAt })

    if (['electrical_hazard', 'fire', 'security_threat'].includes(type)) {
      const departmentCode = type === 'security_threat' ? 'civil' : 'electrical'
      const assignee = type === 'electrical_hazard' ? ref.users.staff : rng.pick(ref.staffByDepartment[departmentCode])
      const closed = status === 'closed'
      const createdAt = at(0.35)
      const workOrder = ctx.add('work-orders', {
        id: ctx.id(), societyId: ref.societyId, referenceNo: null, title: `Follow-up: ${title}`, scope: description, source: 'emergency',
        complaintId: null, maintenancePlanId: null, incidentId: incident.id, parentWorkOrderId: null, locationId: location.id, blockId: location.blockId,
        assetId: type === 'fire' ? ref.asset['GEN-01'] : null, priority: severity === 'low' ? 'medium' : severity === 'emergency' ? 'emergency' : 'high',
        requiredSkillId: ref.skill[departmentCode === 'civil' ? 'general_maintenance' : 'electrical'],
        status: closed ? 'closed' : 'in_progress', assigneeId: assignee.id, teamId: null, supervisorId: responder.id,
        dueAt: ctx.iso(Date.parse(createdAt) + 6 * HOUR),
        checklist: [
          { id: ctx.id(), label: 'Make the area safe', labelBn: null, required: true, readingUnit: null, done: true, reading: null, note: null, doneAt: at(0.45), doneBy: assignee.id },
          { id: ctx.id(), label: 'Permanent repair', labelBn: null, required: true, readingUnit: null, done: closed, reading: null, note: null, doneAt: closed ? at(0.8) : null, doneBy: closed ? assignee.id : null },
        ],
        materials: [], safetyNotes: 'Follow the emergency safety procedure.', attachments: [], pause: null,
        completion: closed ? { summary: 'Permanent repair completed.', timeSpentMinutes: 180, followUpNeeded: false, followUpNote: null, attachments: [], submittedAt: at(0.8) } : null,
        verification: closed ? { result: 'approved', comment: null, verifiedBy: responder.id, verifiedAt: at(0.9) } : null,
        verificationHistory: closed ? [{ result: 'approved', comment: null, verifiedBy: responder.id, verifiedAt: at(0.9) }] : [],
        returnCount: 0, assignedAt: createdAt, acceptedAt: at(0.38), startedAt: at(0.4), submittedAt: closed ? at(0.8) : null, closedAt: closed ? at(0.9) : null,
        cancelledAt: null, cancelReason: null, overdueNotifiedAt: null, dueSoonNotifiedAt: null,
        createdAt, updatedAt: closed ? at(0.9) : at(0.4), createdBy: admin.id,
      })
      incident.workOrderIds.push(workOrder.id)
      incident.updates.push({ id: ctx.id(), at: createdAt, actorId: admin.id, type: 'work_order_created', note: null, riskLevel: null, workOrderId: workOrder.id })
      incident.updates.sort((a, b) => a.at.localeCompare(b.at))
      ctx.add('work-order-updates', { id: ctx.id(), societyId: ref.societyId, workOrderId: workOrder.id, type: 'created', note: null, attachments: [], metadata: { incidentId: incident.id }, actorId: admin.id, createdAt })
      ctx.notify(assignee.id, 'work_order.assigned', { params: { title: workOrder.title }, entityType: 'work_order', entityId: workOrder.id, at: createdAt, priority: 'critical' })
    }
    if (status === 'closed') {
      ctx.notify(reporter.id, 'incident.closed', { params: {}, entityType: 'incident', entityId: incident.id, at: incident.closedAt })
      ctx.audit(admin, 'incident.closed', 'incident', incident.id, incident.closedAt)
    }
  }
}

function buildPatrols(ctx) {
  const { ref, rng } = ctx
  const admin = ref.users.admin
  const createdMs = ctx.now - 120 * DAY
  const checklist = (name, nameBn, shiftCode, items, locationCodes) =>
    ctx.add('patrol-checklists', {
      id: ctx.id(), societyId: ref.societyId, name, nameBn, description: null,
      items: items.map(([label, labelBn]) => ({ id: ctx.id(), label, labelBn })),
      locationIds: locationCodes.map((code) => ref.location[code]), shiftId: ref.shift[shiftCode], isActive: true,
      ...stamp(ctx, createdMs, admin.id),
    })

  const night = checklist('Night perimeter round', 'রাতের সীমানা টহল', 'night', [
    ['Main gate locked after 23:00', 'রাত ১১টার পর প্রধান ফটক বন্ধ'],
    ['North gate locked', 'উত্তর ফটক বন্ধ'],
    ['Boundary wall intact', 'সীমানা প্রাচীর অক্ষত'],
    ['Streetlights working on perimeter roads', 'সীমানা রাস্তায় সড়কবাতি জ্বলছে'],
    ['Pump rooms locked', 'পাম্প ঘর তালাবদ্ধ'],
    ['Generator room secure', 'জেনারেটর কক্ষ সুরক্ষিত'],
  ], ['GATE-MAIN', 'GATE-N', 'PUMP-R1', 'PUMP-R2', 'GEN-ROOM'])
  const day = checklist('Day common-area round', 'দিনের সাধারণ এলাকা টহল', 'morning', [
    ['Parks and playground safe', 'পার্ক ও খেলার মাঠ নিরাপদ'],
    ['No unknown vehicles parked', 'অপরিচিত গাড়ি নেই'],
    ['Community hall locked when unused', 'ব্যবহার না হলে কমিউনিটি হল বন্ধ'],
    ['Waste point clean', 'বর্জ্য কেন্দ্র পরিষ্কার'],
  ], ['PARK-C', 'PLAY-01', 'HALL', 'WASTE-01'])

  const guards = ref.staffByDepartment.security
  for (let daysAgo = 7; daysAgo >= 0; daysAgo -= 1) {
    for (const [template, hourLocal] of [[night, 1], [night, 4], [day, 10], [day, 16]]) {
      const startMs = Date.parse(`${ctx.iso(ctx.now - daysAgo * DAY).slice(0, 10)}T00:00:00Z`) + (hourLocal * 60 - ctx.offset) * MINUTE + rng.int(0, 20) * MINUTE
      if (startMs > ctx.now - 30 * MINUTE) continue
      const guard = daysAgo % 2 === 0 && template === night ? ref.users.security : rng.pick(guards)
      const inProgress = ctx.now - startMs < 40 * MINUTE
      const results = template.items.map((item) => {
        const ok = !rng.chance(0.07)
        return { itemId: item.id, ok, note: ok ? null : rng.pick(['Light not working, complaint raised.', 'Lock found open, secured.', 'Reported to supervisor.']) }
      })
      ctx.add('patrol-rounds', {
        id: ctx.id(), societyId: ref.societyId, checklistId: template.id, guardId: guard.id,
        startedAt: ctx.iso(startMs), completedAt: inProgress ? null : ctx.iso(startMs + rng.int(25, 50) * MINUTE),
        status: inProgress ? 'in_progress' : 'completed', results: inProgress ? results.slice(0, 2) : results,
        notes: rng.chance(0.15) ? 'All quiet.' : null, incidentIds: [],
        ...stamp(ctx, startMs, guard.id),
      })
    }
  }
}

function buildEmergencyContacts(ctx) {
  const { ref } = ctx
  const admin = ref.users.admin
  const contacts = [
    ['Society Office', 'সোসাইটি অফিস', 'society_office', '01700000101', null, false, 'Open 09:00–18:00, Saturday–Thursday'],
    ['Security Control Room', 'নিরাপত্তা নিয়ন্ত্রণ কক্ষ', 'security', '01700000102', '01700000103', true, null],
    ['Duty Supervisor', 'দায়িত্বপ্রাপ্ত সুপারভাইজার', 'supervisor', '01700000104', null, true, 'Rotates with the roster'],
    ['National Emergency Service', 'জাতীয় জরুরি সেবা', 'police', '999', null, true, 'Police, fire and ambulance'],
    ['Fire Service (local station)', 'ফায়ার সার্ভিস (স্থানীয় স্টেশন)', 'fire', '01700000105', null, true, null],
    ['Ambulance (partner hospital)', 'অ্যাম্বুলেন্স (সহযোগী হাসপাতাল)', 'medical', '01700000106', null, true, null],
    ['Electricity Utility Helpline', 'বিদ্যুৎ সেবা হেল্পলাইন', 'utility', '01700000107', null, true, null],
    ['Water Utility Helpline', 'পানি সেবা হেল্পলাইন', 'utility', '01700000108', null, false, null],
  ]
  contacts.forEach(([name, nameBn, category, phone, alternatePhone, available24h, notes], index) =>
    ctx.add('emergency-contacts', {
      id: ctx.id(), societyId: ref.societyId, name, nameBn, category, phone, alternatePhone, available24h, notes, sortOrder: index + 1, isActive: true,
      ...stamp(ctx, ctx.now - 200 * DAY, admin.id),
    }),
  )
}

function buildStaffMessages(ctx) {
  const { ref, rng } = ctx
  const staff = ref.users.staff
  const openOrder = (userId) => ctx.db['work-orders'].find((row) => row.assigneeId === userId && ['accepted', 'in_progress', 'paused'].includes(row.status))
  const someone = (department) => rng.pick(ref.staffByDepartment[department].slice(1))
  const list = [
    [staff, 'material_request', 'Need 2 more LED fixtures and 10 m cable for the jogging track job.', 'normal', 0.2, 'open'],
    [staff, 'blocker', 'Pump room 1 is locked and the key is not at the control room.', 'important', 1.5, 'resolved'],
    [someone('plumbing'), 'blocker', 'Main valve for Block B is jammed; cannot shut supply to fix the leak.', 'important', 0.1, 'acknowledged'],
    [someone('cleaning'), 'general', 'Cleaning trolley wheel is broken, please arrange a replacement.', 'normal', 2.5, 'open'],
    [someone('drainage'), 'emergency', 'Drain overflow entering the Block E lobby, need extra hands now.', 'critical', 0.04, 'open'],
    [someone('gardening'), 'material_request', 'Need fertiliser and two new hose pipes for Central Park.', 'normal', 5, 'resolved'],
  ]
  for (const [from, type, body, priority, daysAgo, status] of list) {
    const createdMs = ctx.now - daysAgo * DAY
    const supervisorId = ctx.db['staff-profiles'].find((row) => row.userId === from.id)?.supervisorId ?? ref.users.supervisor.id
    const handledAt = status === 'open' ? null : ctx.iso(ctx.clamp(createdMs + rng.int(10, 120) * MINUTE))
    const message = ctx.add('staff-messages', {
      id: ctx.id(), societyId: ref.societyId, type, body, priority, workOrderId: openOrder(from.id)?.id ?? null, attachments: [],
      fromId: from.id, status, handledBy: status === 'open' ? null : supervisorId, handledAt,
      resolutionNote: status === 'resolved' ? 'Arranged from the store.' : null,
      ...stamp(ctx, createdMs, from.id), updatedAt: handledAt ?? ctx.iso(createdMs),
    })
    const recipients = [supervisorId, ...(type === 'emergency' ? [ref.users.admin.id] : [])]
    for (const userId of recipients) {
      ctx.notify(userId, 'staff_message.received', { params: { type, from: from.name }, entityType: 'staff_message', entityId: message.id, at: message.createdAt, priority })
    }
    if (handledAt) ctx.notify(from.id, `staff_message.${status}`, { params: {}, entityType: 'staff_message', entityId: message.id, at: handledAt })
  }
}

function buildLoginAudits(ctx) {
  const { ref, rng } = ctx
  for (const user of Object.values(ref.users)) {
    const sessions = rng.int(3, 8)
    for (let index = 0; index < sessions; index += 1) {
      const at = ctx.iso(ctx.now - rng.int(30, 14 * 24 * 60) * MINUTE)
      ctx.audit(user, 'auth.login', 'user', user.id, at)
    }
    const latest = ctx.db['audit-logs'].filter((row) => row.actorId === user.id && row.action === 'auth.login').map((row) => row.createdAt).sort().at(-1)
    user.lastLoginAt = latest ?? null
  }
  ctx.audit(null, 'auth.login_failed', 'user', null, ctx.iso(ctx.now - 3 * HOUR), { metadata: { identifier: 'admin@society.test' } })
}

export function buildCommunication(ctx) {
  buildAnnouncements(ctx)
  buildIncidents(ctx)
  buildPatrols(ctx)
  buildEmergencyContacts(ctx)
  buildStaffMessages(ctx)
  buildLoginAudits(ctx)
}

import { DEFAULT_PREFERENCES } from '../src/domain/preferences.js'

export const DEMO_PASSWORD = 'password123'

const FIRST = ['Rahim', 'Karim', 'Jamal', 'Kamal', 'Nasir', 'Faruk', 'Habib', 'Selim', 'Rafiq', 'Shahin', 'Mizan', 'Anwar', 'Sohel', 'Rubel', 'Tanvir', 'Imran', 'Arif', 'Masud', 'Jahid', 'Shakil', 'Nusrat', 'Farzana', 'Sharmin', 'Taslima', 'Ruma', 'Shirin', 'Nasrin', 'Sabina', 'Lipi', 'Mitu', 'Ayesha', 'Fatema', 'Sadia', 'Tania', 'Rehana', 'Tahmid', 'Nafis', 'Rakib', 'Sumaiya', 'Jannat']
const LAST = ['Hossain', 'Rahman', 'Ahmed', 'Islam', 'Uddin', 'Khan', 'Chowdhury', 'Alam', 'Miah', 'Sarkar', 'Talukder', 'Biswas', 'Das', 'Roy', 'Akter', 'Begum', 'Haque', 'Kabir', 'Siddique', 'Molla']

/** [email, name, role] — documented in README; every demo account uses DEMO_PASSWORD. */
const DEMO = {
  admin: ['admin@society.test', 'Mahmudul Hasan', 'society-admin'],
  supervisor: ['supervisor@society.test', 'Abdul Karim', 'supervisor'],
  supervisor2: ['supervisor2@society.test', 'Shafiqul Islam', 'supervisor'],
  supervisor3: ['supervisor3@society.test', 'Nazma Akter', 'supervisor'],
  staff: ['staff@society.test', 'Rubel Mia', 'staff'],
  security: ['security@society.test', 'Abul Kashem', 'security'],
  committee: ['committee@society.test', 'Dr. Farhana Rahman', 'committee'],
  tenant: ['tenant@society.test', 'Sadia Islam', 'tenant'],
  owner: ['owner@society.test', 'Tariqul Alam', 'owner'],
}

/** department → [count, skills, teamKey] */
const WORKFORCE = [
  ['electrical', 4, ['electrical', 'generator_operation'], 'electrical'],
  ['plumbing', 4, ['plumbing', 'pump_operation'], 'plumbing'],
  ['cleaning', 6, ['cleaning'], 'cleaning'],
  ['gardening', 3, ['gardening'], 'gardening'],
  ['drainage', 3, ['drainage', 'cleaning'], 'drainage'],
  ['civil', 4, ['general_maintenance', 'pump_operation'], 'civil'],
  ['security', 5, ['security_patrol', 'first_aid'], 'security'],
]

export function buildPeople(ctx) {
  const { rng } = ctx
  let phoneCounter = 1
  let nameIndex = 0
  const createdAt = ctx.iso(ctx.now - 380 * 86_400_000)
  const usedNames = new Set(Object.values(DEMO).map(([, name]) => name))

  const nextName = () => {
    for (;;) {
      const name = `${FIRST[(nameIndex * 7) % FIRST.length]} ${LAST[(nameIndex * 3 + Math.floor(nameIndex / FIRST.length)) % LAST.length]}`
      nameIndex += 1
      if (!usedNames.has(name)) {
        usedNames.add(name)
        return name
      }
    }
  }

  const createUser = ({ email = null, name = nextName(), role, language = 'en', status = 'active' }) => {
    const phone = `017${String(phoneCounter++).padStart(8, '0')}`
    const slug = name.toLowerCase().replace(/[^a-z]+/g, '.').replace(/^\.|\.$/g, '')
    return ctx.add('users', {
      id: ctx.id(),
      societyId: ctx.ref.societyId,
      name,
      email: email ?? `${slug}${phoneCounter}@mail.test`,
      phone,
      password: DEMO_PASSWORD,
      role,
      status,
      inviteToken: null,
      avatarUrl: null,
      preferences: { ...DEFAULT_PREFERENCES, language },
      lastLoginAt: null,
      createdAt,
      updatedAt: createdAt,
      createdBy: null,
    })
  }

  ctx.ref.users = {}
  for (const [key, [email, name, role]] of Object.entries(DEMO)) {
    ctx.ref.users[key] = createUser({ email, name, role, language: key === 'tenant' ? 'bn' : 'en' })
  }
  ctx.ref.users.owner.preferences.palette = 'forest-sage'
  ctx.ref.users.supervisor.preferences.palette = 'charcoal-emerald'

  // ── Zones, teams and staff profiles ───────────────────────────────────────
  const { block, department, skill, shift } = ctx.ref
  const supervisors = [ctx.ref.users.supervisor, ctx.ref.users.supervisor2, ctx.ref.users.supervisor3]
  const zones = [[block.A, block.B], [block.C, block.D], [block.E, block.F]]
  ctx.db.blocks.forEach((row, index) => {
    row.supervisorId = supervisors[Math.floor(index / 2)].id
  })

  const team = (code, name, nameBn, departmentCode, supervisor, zoneIds) =>
    ctx.add('teams', {
      id: ctx.id(), societyId: ctx.ref.societyId, code, name, nameBn, description: null,
      departmentId: department[departmentCode], supervisorId: supervisor.id, zoneIds, isActive: true,
      createdAt, updatedAt: createdAt, createdBy: null,
    })
  ctx.ref.team = {
    electrical: team('ELEC', 'Electrical Team', 'বৈদ্যুতিক দল', 'electrical', supervisors[0], []),
    plumbing: team('PLMB', 'Plumbing Team', 'প্লাম্বিং দল', 'plumbing', supervisors[1], []),
    cleaningNorth: team('CLN-N', 'Cleaning Team North', 'পরিচ্ছন্নতা দল (উত্তর)', 'cleaning', supervisors[0], [block.A, block.B, block.C]),
    cleaningSouth: team('CLN-S', 'Cleaning Team South', 'পরিচ্ছন্নতা দল (দক্ষিণ)', 'cleaning', supervisors[2], [block.D, block.E, block.F]),
    gardening: team('GRDN', 'Garden Team', 'বাগান দল', 'gardening', supervisors[2], []),
    drainage: team('DRN', 'Drainage Team', 'ড্রেনেজ দল', 'drainage', supervisors[1], []),
    civil: team('CIVL', 'Civil & General Team', 'সিভিল ও সাধারণ দল', 'civil', supervisors[0], []),
    security: team('SEC', 'Security Team', 'নিরাপত্তা দল', 'security', supervisors[1], []),
  }

  let employee = 1
  const profile = (user, { departmentCode, skills, teamRecord, zoneIds = [], shiftCodes, weeklyOffDay, designation }) =>
    ctx.add('staff-profiles', {
      id: ctx.id(), societyId: ctx.ref.societyId, userId: user.id, employeeCode: `EMP-${String(employee++).padStart(3, '0')}`,
      departmentId: department[departmentCode], designation, joiningDate: ctx.iso(ctx.now - rng.int(200, 2500) * 86_400_000).slice(0, 10),
      employmentStatus: rng.weighted([['permanent', 7], ['contract', 3]]), skillIds: skills.map((code) => skill[code]),
      teamId: teamRecord?.id ?? null, supervisorId: teamRecord?.supervisorId ?? null, zoneIds,
      shiftEligibilityIds: shiftCodes.map((code) => shift[code]), weeklyOffDay,
      emergencyContact: { name: nextName(), phone: `018${String(phoneCounter++).padStart(8, '0')}`, relation: rng.pick(['Spouse', 'Brother', 'Father', 'Sister']) },
      certifications: [], notes: null, isActive: true, assignmentHistory: [],
      createdAt, updatedAt: createdAt, createdBy: null,
    })

  supervisors.forEach((user, index) =>
    profile(user, { departmentCode: 'civil', skills: ['general_maintenance', 'first_aid'], teamRecord: null, zoneIds: zones[index], shiftCodes: ['general'], weeklyOffDay: 5, designation: 'Zone Supervisor' }),
  )

  ctx.ref.staffByDepartment = {}
  let offDay = 0
  for (const [departmentCode, count, skills, teamKey] of WORKFORCE) {
    const members = []
    for (let index = 0; index < count; index += 1) {
      const isDemo = (departmentCode === 'electrical' || departmentCode === 'security') && index === 0
      const user = isDemo ? ctx.ref.users[departmentCode === 'electrical' ? 'staff' : 'security'] : createUser({ role: departmentCode === 'security' ? 'security' : 'staff', language: rng.chance(0.6) ? 'bn' : 'en' })
      const teamRecord = teamKey === 'cleaning' ? (index < 3 ? ctx.ref.team.cleaningNorth : ctx.ref.team.cleaningSouth) : ctx.ref.team[teamKey]
      profile(user, {
        departmentCode,
        skills: index === 0 && departmentCode !== 'security' ? skills : skills.slice(0, 1).concat(rng.chance(0.3) ? skills.slice(1) : []),
        teamRecord,
        zoneIds: teamRecord.zoneIds,
        shiftCodes: departmentCode === 'security' ? ['morning', 'evening', 'night'] : ['morning', 'evening', 'general'],
        weeklyOffDay: offDay++ % 7,
        designation: departmentCode === 'security' ? 'Security Guard' : index === 0 ? 'Senior Technician' : 'Technician',
      })
      members.push(user)
    }
    ctx.ref.staffByDepartment[departmentCode] = members
  }
  // Demo staff should be on duty most days for a lively dashboard.
  ctx.db['staff-profiles'].find((row) => row.userId === ctx.ref.users.staff.id).weeklyOffDay = 5

  // ── Residents and memberships ─────────────────────────────────────────────
  const { properties } = ctx.ref
  const ownerPool = []
  const membership = (user, property, relationship, startDate, extra = {}) =>
    ctx.add('memberships', {
      id: ctx.id(), societyId: ctx.ref.societyId, userId: user.id, propertyId: property.id, relationship, startDate,
      endDate: null, endReason: null, isPrimary: relationship !== 'owner' || property.occupancyStatus === 'owner_occupied',
      notes: null, status: 'active', createdAt, updatedAt: createdAt, createdBy: ctx.ref.users.admin.id, ...extra,
    })
  const yearsAgo = (min, max) => ctx.iso(ctx.now - rng.int(min * 365, max * 365) * 86_400_000).slice(0, 10)
  const monthsAgo = (min, max) => ctx.iso(ctx.now - rng.int(min * 30, max * 30) * 86_400_000).slice(0, 10)

  const byCode = Object.fromEntries(properties.map((row) => [row.unitCode, row]))
  const demoOwnerHome = byCode['A-2A']
  const demoRented = byCode['A-1B']
  demoOwnerHome.occupancyStatus = 'owner_occupied'
  demoRented.occupancyStatus = 'rented'
  membership(ctx.ref.users.owner, demoOwnerHome, 'owner', yearsAgo(5, 6))
  membership(ctx.ref.users.owner, demoRented, 'owner', yearsAgo(3, 4), { isPrimary: false })
  membership(ctx.ref.users.tenant, demoRented, 'tenant', monthsAgo(10, 14))
  ownerPool.push(ctx.ref.users.owner)

  ctx.ref.residents = [ctx.ref.users.owner, ctx.ref.users.tenant]
  for (const property of properties) {
    if (property === demoOwnerHome || property === demoRented) continue
    property.occupancyStatus = rng.weighted([['owner_occupied', 58], ['rented', 32], ['vacant', 10]])
    if (property.occupancyStatus === 'vacant') {
      const owner = ownerPool.length > 4 && rng.chance(0.5) ? rng.pick(ownerPool) : createUser({ role: 'owner' })
      if (!ownerPool.includes(owner)) ownerPool.push(owner)
      membership(owner, property, 'owner', yearsAgo(1, 8), { isPrimary: false })
      continue
    }
    if (property.occupancyStatus === 'owner_occupied') {
      const owner = createUser({ role: 'owner', language: rng.chance(0.5) ? 'bn' : 'en' })
      ownerPool.push(owner)
      ctx.ref.residents.push(owner)
      membership(owner, property, 'owner', yearsAgo(1, 9))
      continue
    }
    const owner = ownerPool.length > 4 && rng.chance(0.35) ? rng.pick(ownerPool) : createUser({ role: 'owner' })
    if (!ownerPool.includes(owner)) ownerPool.push(owner)
    membership(owner, property, 'owner', yearsAgo(1, 8), { isPrimary: false })
    const tenant = createUser({ role: 'tenant', language: rng.chance(0.5) ? 'bn' : 'en' })
    ctx.ref.residents.push(tenant)
    membership(tenant, property, 'tenant', monthsAgo(1, 40))
  }

  // Two former tenants: history stays, access is gone.
  for (const property of properties.filter((row) => row.occupancyStatus === 'rented').slice(2, 4)) {
    const former = createUser({ role: 'tenant', status: 'deactivated' })
    const start = monthsAgo(30, 40)
    membership(former, property, 'tenant', start, { status: 'ended', endDate: monthsAgo(3, 12), endReason: 'Moved out', isPrimary: false })
    ctx.audit(ctx.ref.users.admin, 'user.deactivated', 'user', former.id, ctx.iso(ctx.now - rng.int(60, 300) * 86_400_000), { reason: 'Moved out of the society' })
  }

  ctx.ref.memberProperty = (userId) => {
    const row = ctx.db.memberships.find((entry) => entry.userId === userId && entry.status === 'active' && entry.isPrimary)
    return row ? ctx.db.properties.find((property) => property.id === row.propertyId) : null
  }
}

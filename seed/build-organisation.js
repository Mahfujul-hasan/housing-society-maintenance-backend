import { ROLE_DEFAULTS } from '../src/auth/permissions.js'
import { DEFAULT_SOCIETY_SETTINGS } from '../src/domain/society.js'
import { toBnDigits } from './context.js'

const DEPARTMENTS = [
  ['electrical', 'Electrical', 'বৈদ্যুতিক'],
  ['plumbing', 'Plumbing', 'প্লাম্বিং'],
  ['cleaning', 'Cleaning', 'পরিচ্ছন্নতা'],
  ['gardening', 'Gardening', 'বাগান পরিচর্যা'],
  ['drainage', 'Drainage', 'ড্রেনেজ'],
  ['civil', 'Civil & General', 'সিভিল ও সাধারণ'],
  ['security', 'Security', 'নিরাপত্তা'],
]

const SKILLS = [
  ['electrical', 'Electrical work', 'বৈদ্যুতিক কাজ'],
  ['plumbing', 'Plumbing', 'প্লাম্বিং'],
  ['cleaning', 'Cleaning', 'পরিচ্ছন্নতা'],
  ['gardening', 'Gardening', 'বাগান পরিচর্যা'],
  ['drainage', 'Drain cleaning', 'ড্রেন পরিষ্কার'],
  ['general_maintenance', 'General maintenance', 'সাধারণ রক্ষণাবেক্ষণ'],
  ['pump_operation', 'Pump operation', 'পাম্প পরিচালনা'],
  ['generator_operation', 'Generator operation', 'জেনারেটর পরিচালনা'],
  ['security_patrol', 'Security patrol', 'নিরাপত্তা টহল'],
  ['first_aid', 'First aid', 'প্রাথমিক চিকিৎসা'],
]

const SHIFTS = [
  ['morning', 'Morning', 'সকাল', '06:00', '14:00', '#F59E0B'],
  ['evening', 'Evening', 'বিকাল', '14:00', '22:00', '#6366F1'],
  ['night', 'Night', 'রাত', '22:00', '06:00', '#1E293B'],
  ['general', 'General', 'সাধারণ', '09:00', '17:00', '#0D9488'],
]

const BLOCK_LETTERS = ['A', 'B', 'C', 'D', 'E', 'F']
const BLOCK_BN = { A: 'এ', B: 'বি', C: 'সি', D: 'ডি', E: 'ই', F: 'এফ' }

/** [code, name, nameBn, type, blockLetter|null, description] */
const LOCATIONS = [
  ['GATE-MAIN', 'Main Gate', 'প্রধান ফটক', 'gate', null, 'Primary vehicle and pedestrian entrance'],
  ['GATE-N', 'North Gate', 'উত্তর ফটক', 'gate', null, 'Pedestrian gate, closed 23:00–05:00'],
  ['PARK-C', 'Central Park', 'কেন্দ্রীয় পার্ক', 'park', 'C', null],
  ['PARK-L', 'Lake View Park', 'লেক ভিউ পার্ক', 'park', 'E', null],
  ['PLAY-01', "Children's Playground", 'শিশুদের খেলার মাঠ', 'park', 'B', null],
  ['HALL', 'Community Hall', 'কমিউনিটি হল', 'facility', 'D', 'Ground floor hall with kitchen and store room'],
  ['JOG', 'Jogging Track', 'জগিং ট্র্যাক', 'common_area', 'E', null],
  ['PUMP-R1', 'Water Pump Room 1', 'পানির পাম্প ঘর ১', 'utility', 'B', 'Key kept at the security control room'],
  ['PUMP-R2', 'Water Pump Room 2', 'পানির পাম্প ঘর ২', 'utility', 'E', 'Key kept at the security control room'],
  ['SUBST', 'Electrical Substation', 'বৈদ্যুতিক সাবস্টেশন', 'utility', null, 'Authorised electrical staff only'],
  ['GEN-ROOM', 'Generator Room', 'জেনারেটর কক্ষ', 'utility', 'D', null],
  ['DRN-MAIN', 'Central Drain Line', 'কেন্দ্রীয় ড্রেন লাইন', 'drain', null, 'Runs along Roads 03, 06 and 09'],
  ['WASTE-01', 'Waste Collection Point', 'বর্জ্য সংগ্রহ কেন্দ্র', 'common_area', 'F', 'City corporation pickup at 07:00'],
]

/** [code, name, type, locationCode, blockLetter|null] */
const ASSETS = [
  ['PUMP-01', 'Water Pump 1', 'pump', 'PUMP-R1', 'B'],
  ['PUMP-02', 'Water Pump 2', 'pump', 'PUMP-R2', 'E'],
  ['GEN-01', 'Main Generator (250 kVA)', 'generator', 'GEN-ROOM', 'D'],
  ['GEN-02', 'Standby Generator (100 kVA)', 'generator', 'GEN-ROOM', 'D'],
  ['TRF-01', 'Substation Transformer', 'transformer', 'SUBST', null],
  ['CCTV-01', 'CCTV System (32 cameras)', 'cctv', 'GATE-MAIN', null],
  ['FIRE-01', 'Fire Extinguishers – Community Hall', 'fire_equipment', 'HALL', 'D'],
  ['FIRE-02', 'Fire Extinguishers – Generator Room', 'fire_equipment', 'GEN-ROOM', 'D'],
  ...BLOCK_LETTERS.map((letter) => [`STL-${letter}`, `Streetlight Cluster – Block ${letter}`, 'streetlight', null, letter]),
]

const CATEGORIES = [
  ['road', 'Road & infrastructure', 'রাস্তা ও অবকাঠামো', 'Potholes, damaged pavement, broken footpath, unsafe cover', 'medium', 'civil', 'general_maintenance', 'construction'],
  ['drainage', 'Drainage & waterlogging', 'ড্রেনেজ ও জলাবদ্ধতা', 'Blocked drain, standing water, damaged manhole', 'high', 'drainage', 'drainage', 'waves'],
  ['lighting', 'Street lighting & electricity', 'সড়কবাতি ও বিদ্যুৎ', 'Streetlight outage, exposed wiring, common-area electrical fault', 'medium', 'electrical', 'electrical', 'lightbulb'],
  ['water', 'Water supply & plumbing', 'পানি সরবরাহ ও প্লাম্বিং', 'Low pressure, pipe leak, pump issue, common tap failure', 'high', 'plumbing', 'plumbing', 'droplets'],
  ['waste', 'Waste & cleanliness', 'বর্জ্য ও পরিচ্ছন্নতা', 'Missed collection, overflowing bin, dirty road/common area', 'low', 'cleaning', 'cleaning', 'trash-2'],
  ['security', 'Security', 'নিরাপত্তা', 'Suspicious activity, broken gate, unsafe access point', 'high', 'security', 'security_patrol', 'shield'],
  ['parks', 'Parks & landscaping', 'পার্ক ও বাগান', 'Damaged play equipment, fallen branch, overgrown grass', 'low', 'gardening', 'gardening', 'trees'],
  ['facilities', 'Common facilities', 'সাধারণ সুবিধাসমূহ', 'Lift, common room or playground issue, shared facility damage', 'medium', 'civil', 'general_maintenance', 'building'],
  ['other', 'Other', 'অন্যান্য', 'Issue not covered by existing categories; Admin may recategorize', 'low', 'civil', null, 'circle-help'],
]

const SLA_RULES = [
  ['emergency', 10, 120, 'Immediate danger: acknowledge within 10 minutes, stabilise within 2 hours.'],
  ['high', 30, 360, 'Major disruption or safety risk without immediate threat to life.'],
  ['medium', 240, 1440, 'Localised issue affecting residents or common services.'],
  ['low', 1440, 4320, 'Cosmetic, minor or non-urgent maintenance.'],
]

export function buildOrganisation(ctx) {
  const { db, rng } = ctx
  const createdAt = ctx.iso(ctx.now - 400 * 86_400_000)
  const base = (extra) => ({ id: ctx.id(), societyId: ctx.ref.societyId, ...extra, createdAt, updatedAt: createdAt, createdBy: null })

  ctx.ref.societyId = ctx.id()
  db.societies.push({
    id: ctx.ref.societyId,
    code: 'GVHS',
    name: 'Green Valley Housing Society',
    nameBn: 'গ্রিন ভ্যালি হাউজিং সোসাইটি',
    address: 'Road 7, Sector 10, Uttara, Dhaka 1230',
    phone: '+8801700000100',
    email: 'office@greenvalley.test',
    timezone: 'Asia/Dhaka',
    utcOffsetMinutes: ctx.offset,
    defaultLanguage: 'en',
    logoUrl: null,
    settings: structuredClone(DEFAULT_SOCIETY_SETTINGS),
    createdAt,
    updatedAt: createdAt,
  })

  db.roles.push(...ROLE_DEFAULTS.map((role) => base({ ...role, permissions: [...role.permissions].sort() })))

  ctx.ref.department = {}
  for (const [code, name, nameBn] of DEPARTMENTS) {
    ctx.ref.department[code] = ctx.add('departments', base({ code, name, nameBn, description: null, isActive: true })).id
  }
  ctx.ref.skill = {}
  for (const [code, name, nameBn] of SKILLS) {
    ctx.ref.skill[code] = ctx.add('skills', base({ code, name, nameBn, description: null, isActive: true })).id
  }
  ctx.ref.shift = {}
  ctx.ref.shiftRecord = {}
  for (const [code, name, nameBn, startTime, endTime, color] of SHIFTS) {
    const shift = ctx.add('shifts', base({ code, name, nameBn, startTime, endTime, breakMinutes: code === 'general' ? 60 : 30, days: [0, 1, 2, 3, 4, 5, 6], color, isActive: true }))
    ctx.ref.shift[code] = shift.id
    ctx.ref.shiftRecord[code] = shift
  }

  ctx.ref.block = {}
  for (const letter of BLOCK_LETTERS) {
    const block = ctx.add('blocks', base({ code: letter, name: `Block ${letter}`, nameBn: `ব্লক ${BLOCK_BN[letter]}`, description: null, supervisorId: null, isActive: true }))
    ctx.ref.block[letter] = block.id
  }

  ctx.ref.location = {}
  ctx.ref.roads = []
  for (let index = 1; index <= 12; index += 1) {
    const number = String(index).padStart(2, '0')
    const letter = BLOCK_LETTERS[Math.floor((index - 1) / 2)]
    const road = ctx.add('locations', base({
      code: `R${number}`, name: `Road ${number}`, nameBn: `রোড ${toBnDigits(number)}`, type: 'road', blockId: ctx.ref.block[letter],
      description: null, accessNotes: null, latitude: null, longitude: null,
      condition: rng.weighted([['good', 6], ['fair', 3], ['poor', 1]]), isActive: true, inspections: [], lastInspectedAt: null,
    }))
    ctx.ref.location[`R${number}`] = road.id
    ctx.ref.roads.push(road)
  }
  for (const [code, name, nameBn, type, letter, description] of LOCATIONS) {
    const location = ctx.add('locations', base({
      code, name, nameBn, type, blockId: letter ? ctx.ref.block[letter] : null, description, accessNotes: null,
      latitude: null, longitude: null, condition: rng.weighted([['good', 7], ['fair', 2], ['poor', 1]]), isActive: true,
      inspections: [], lastInspectedAt: ctx.iso(ctx.now - rng.int(3, 60) * 86_400_000),
    }))
    ctx.ref.location[code] = location.id
  }

  ctx.ref.properties = []
  for (const letter of BLOCK_LETTERS) {
    for (let floor = 1; floor <= 4; floor += 1) {
      for (const unit of ['A', 'B', 'C', 'D']) {
        const roadIndex = BLOCK_LETTERS.indexOf(letter) * 2 + (unit < 'C' ? 0 : 1)
        const property = ctx.add('properties', base({
          unitCode: `${letter}-${floor}${unit}`, blockId: ctx.ref.block[letter], roadLocationId: ctx.ref.roads[roadIndex].id,
          floor, type: 'flat', occupancyStatus: 'vacant', notes: null, isActive: true,
        }))
        ctx.ref.properties.push(property)
      }
    }
  }

  ctx.ref.asset = {}
  for (const [code, name, type, locationCode, letter] of ASSETS) {
    const installed = ctx.iso(ctx.now - rng.int(400, 2400) * 86_400_000).slice(0, 10)
    const asset = ctx.add('assets', base({
      code, name, nameBn: null, type, locationId: locationCode ? ctx.ref.location[locationCode] : null,
      blockId: letter ? ctx.ref.block[letter] : null, serialNumber: `SN-${rng.int(100000, 999999)}`,
      manufacturer: rng.pick(['Pedrollo', 'Cummins', 'Energypac', 'Hikvision', 'Walton', 'Siemens']), model: null,
      installDate: installed, warrantyUntil: null, lastServiceAt: null, nextServiceAt: null,
      condition: rng.weighted([['good', 7], ['fair', 3]]), notes: null, isActive: true,
    }))
    ctx.ref.asset[code] = asset.id
  }

  ctx.ref.category = {}
  ctx.ref.categoryRecord = {}
  CATEGORIES.forEach(([code, name, nameBn, examples, defaultPriority, department, skill, icon], index) => {
    const category = ctx.add('complaint-categories', base({
      code, name, nameBn, description: null, examples, defaultPriority, departmentId: ctx.ref.department[department],
      skillId: skill ? ctx.ref.skill[skill] : null, icon, sortOrder: index + 1, isActive: true,
    }))
    ctx.ref.category[code] = category.id
    ctx.ref.categoryRecord[code] = { ...category, departmentCode: department }
  })

  ctx.ref.sla = {}
  SLA_RULES.forEach(([priority, responseMinutes, resolutionMinutes, description], index) => {
    ctx.add('sla-rules', base({ priority, responseMinutes, resolutionMinutes, businessHoursOnly: false, description, sortOrder: index + 1 }))
    ctx.ref.sla[priority] = { responseMinutes, resolutionMinutes }
  })
}

import { can, supervisedStaffIds } from '../auth/context.js'
import { WORKFORCE_ROLES } from '../auth/permissions.js'
import { createRouter, registerCrud } from '../core/crud.js'
import { filter, findById, findOne } from '../core/db.js'
import { conflict, fieldError } from '../core/http.js'
import { summary, userSummary } from '../core/present.js'
import { DAY_MS, nowIso } from '../core/time.js'
import { WORK_ORDER_OPEN } from '../domain/work-orders.js'

const referenceSchema = {
  code: { type: 'string', required: true, max: 40 },
  name: { type: 'string', required: true, max: 100 },
  nameBn: { type: 'string', max: 100 },
  description: 'text',
  isActive: { type: 'boolean', default: true },
}

const referenceDef = (name, entity, label) => ({
  name,
  entity,
  label,
  permissions: { read: '*', create: 'staff.manage', update: 'staff.manage', delete: 'staff.manage' },
  filters: ['isActive'],
  search: ['code', 'name', 'nameBn'],
  defaultSort: 'name',
  unique: ['code'],
  softDelete: true,
  audit: true,
  schema: referenceSchema,
})

export const departmentDef = referenceDef('departments', 'department', 'Department')
export const skillDef = referenceDef('skills', 'skill', 'Skill')

export const teamDef = {
  ...referenceDef('teams', 'team', 'Team'),
  filters: ['isActive', 'departmentId', 'supervisorId'],
  schema: {
    ...referenceSchema,
    departmentId: { type: 'id', ref: 'departments' },
    supervisorId: { type: 'id', ref: 'users' },
    zoneIds: { type: 'array', of: { type: 'id', ref: 'blocks' }, unique: true, default: [] },
  },
  present: (team, viewer, { detail } = {}) => {
    const members = filter('staff-profiles', (row) => row.teamId === team.id && !row.deletedAt)
    return {
      ...team,
      department: summary('departments', team.departmentId),
      supervisor: userSummary(team.supervisorId, viewer),
      zones: (team.zoneIds ?? []).map((id) => summary('blocks', id)),
      memberCount: members.length,
      ...(detail ? { members: members.map((row) => userSummary(row.userId, viewer)) } : {}),
    }
  },
}

export const shiftDef = {
  name: 'shifts',
  entity: 'shift',
  label: 'Shift',
  permissions: { read: '*', create: 'shift.manage', update: 'shift.manage', delete: 'shift.manage' },
  filters: ['isActive'],
  search: ['code', 'name', 'nameBn'],
  defaultSort: 'startTime',
  unique: ['code'],
  softDelete: true,
  audit: true,
  schema: {
    code: { type: 'string', required: true, max: 20 },
    name: { type: 'string', required: true, max: 60 },
    nameBn: { type: 'string', max: 60 },
    startTime: { type: 'time', required: true },
    endTime: { type: 'time', required: true },
    breakMinutes: { type: 'integer', min: 0, max: 240, default: 0 },
    days: { type: 'array', of: { type: 'integer', min: 0, max: 6 }, unique: true, default: [0, 1, 2, 3, 4, 5, 6] },
    color: { type: 'string', max: 20 },
    isActive: { type: 'boolean', default: true },
  },
}

const EMERGENCY_CONTACT = {
  type: 'object',
  shape: {
    name: { type: 'string', max: 100 },
    phone: 'phone',
    relation: { type: 'string', max: 50 },
  },
}

const profileSchema = {
  userId: { type: 'id', required: true, ref: 'users' },
  employeeCode: { type: 'string', required: true, max: 30 },
  departmentId: { type: 'id', ref: 'departments' },
  designation: { type: 'string', max: 80 },
  joiningDate: 'date',
  employmentStatus: { type: 'enum', values: ['permanent', 'contract', 'temporary'], default: 'permanent' },
  skillIds: { type: 'array', of: { type: 'id', ref: 'skills' }, unique: true, default: [] },
  teamId: { type: 'id', ref: 'teams' },
  supervisorId: { type: 'id', ref: 'users' },
  zoneIds: { type: 'array', of: { type: 'id', ref: 'blocks' }, unique: true, default: [] },
  shiftEligibilityIds: { type: 'array', of: { type: 'id', ref: 'shifts' }, unique: true, default: [] },
  weeklyOffDay: { type: 'integer', min: 0, max: 6 },
  emergencyContact: EMERGENCY_CONTACT,
  certifications: { type: 'array', of: { type: 'string', max: 100 }, default: [] },
  notes: 'text',
  isActive: { type: 'boolean', default: true },
}

const { userId: _userId, ...profileUpdateSchema } = profileSchema

/** Staff profile = employment/operational record. Exposed at /staff. */
export const staffProfileDef = {
  name: 'staff-profiles',
  entity: 'staff_profile',
  label: 'Staff profile',
  permissions: { read: ['staff.view', 'attendance.self'], create: 'staff.manage', update: 'staff.manage' },
  scope: (user) => {
    if (can(user, 'staff.view')) return null
    return (row) => row.userId === user.id
  },
  filters: ['departmentId', 'teamId', 'supervisorId', 'employmentStatus', 'isActive', 'skillIds', 'zoneIds'],
  search: ['employeeCode', 'designation'],
  searchText: (row) => {
    const user = findById('users', row.userId)
    return user ? `${user.name} ${user.phone ?? ''}` : ''
  },
  defaultSort: 'employeeCode',
  unique: ['employeeCode'],
  audit: true,
  schema: profileSchema,
  updateSchema: profileUpdateSchema,
  defaults: () => ({ assignmentHistory: [] }),
  beforeCreate: (record) => {
    const user = findById('users', record.userId)
    if (!WORKFORCE_ROLES.includes(user.role)) throw fieldError('userId', 'must be a supervisor, staff or security account')
    if (findOne('staff-profiles', (row) => row.userId === record.userId && !row.deletedAt)) {
      throw conflict('This user already has a staff profile')
    }
    return record
  },
  afterUpdate: (record, before, req) => {
    const moved =
      JSON.stringify(before.zoneIds) !== JSON.stringify(record.zoneIds) || before.teamId !== record.teamId
    if (moved) {
      record.assignmentHistory = [
        ...(record.assignmentHistory ?? []),
        { at: nowIso(), by: req.user.id, teamId: record.teamId ?? null, zoneIds: record.zoneIds ?? [] },
      ]
    }
  },
  present: (profile, viewer, { detail } = {}) => {
    const output = {
      ...profile,
      user: userSummary(profile.userId, viewer),
      department: summary('departments', profile.departmentId),
      team: summary('teams', profile.teamId),
      supervisor: userSummary(profile.supervisorId, viewer),
      skills: (profile.skillIds ?? []).map((id) => summary('skills', id)),
      zones: (profile.zoneIds ?? []).map((id) => summary('blocks', id)),
    }
    const mayViewPrivate =
      viewer.id === profile.userId || can(viewer, 'staff.manage') || supervisedStaffIds(viewer).has(profile.userId)
    if (!mayViewPrivate) delete output.emergencyContact
    if (!detail) {
      delete output.assignmentHistory
      return output
    }
    const since = Date.now() - 30 * DAY_MS
    const orders = filter('work-orders', (row) => row.assigneeId === profile.userId)
    const attendance = filter('attendance', (row) => row.staffId === profile.userId && Date.parse(row.date) >= since)
    output.stats = {
      openWorkOrders: orders.filter((row) => WORK_ORDER_OPEN.includes(row.status)).length,
      completedLast30Days: orders.filter((row) => row.status === 'closed' && Date.parse(row.closedAt) >= since).length,
      attendanceLast30Days: {
        present: attendance.filter((row) => row.status === 'present').length,
        late: attendance.filter((row) => row.status === 'late').length,
        absent: attendance.filter((row) => row.status === 'absent').length,
        leave: attendance.filter((row) => row.status === 'leave').length,
      },
    }
    return output
  },
}

export const departmentsRouter = registerCrud(createRouter(), departmentDef)
export const skillsRouter = registerCrud(createRouter(), skillDef)
export const teamsRouter = registerCrud(createRouter(), teamDef)
export const shiftsRouter = registerCrud(createRouter(), shiftDef)
export const staffRouter = registerCrud(createRouter(), staffProfileDef)

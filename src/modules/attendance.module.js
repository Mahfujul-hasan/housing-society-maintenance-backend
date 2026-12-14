import { can, supervisedStaffIds } from '../auth/context.js'
import { authorize } from '../auth/middleware.js'
import { audit } from '../core/audit.js'
import { createRouter, getVisible, registerCrud } from '../core/crud.js'
import { findById, findOne, insert, save } from '../core/db.js'
import { conflict, fieldError, forbidden, handle, sendData } from '../core/http.js'
import { summary, userSummary } from '../core/present.js'
import { newId } from '../core/refs.js'
import { MINUTE_MS, addDays, localToIso, nowIso, timeToMinutes } from '../core/time.js'
import { validate } from '../core/validate.js'
import { presentAssignment } from './rosters.module.js'
import { publishedAssignments } from '../domain/rosters.js'
import { societyOffset, societySettings, societyToday } from '../domain/society.js'

export const ATTENDANCE_STATUSES = ['present', 'late', 'absent', 'leave', 'off_duty']

export const attendanceDef = {
  name: 'attendance',
  entity: 'attendance',
  label: 'Attendance record',
  permissions: { read: ['attendance.view.all', 'attendance.view.scoped', 'attendance.view.own'] },
  scope: (user) => {
    if (can(user, 'attendance.view.all')) return null
    const team = can(user, 'attendance.view.scoped') ? supervisedStaffIds(user) : new Set()
    return (row) => row.staffId === user.id || team.has(row.staffId)
  },
  filters: ['staffId', 'status', 'method', 'shiftId', 'date'],
  customFilters: { checkedIn: (row, value) => Boolean(row.checkInAt) === (value === 'true') },
  dateField: 'date',
  defaultSort: '-date',
  present: (record, viewer) => ({
    ...record,
    staff: userSummary(record.staffId, viewer),
    shift: summary('shifts', record.shiftId, ['id', 'code', 'name', 'nameBn', 'startTime', 'endTime']),
  }),
}

const present = (record, user) => attendanceDef.present({ ...record }, user)

function todaysDuty(user) {
  const today = societyToday(user.societyId)
  return publishedAssignments(user.societyId, { from: today, to: today, staffId: user.id })[0] ?? null
}

function shiftBounds(societyId, date, shift) {
  const offset = societyOffset(societyId)
  const start = localToIso(date, shift.startTime, offset)
  const crossesMidnight = timeToMinutes(shift.endTime) <= timeToMinutes(shift.startTime)
  const end = localToIso(crossesMidnight ? addDays(date, 1) : date, shift.endTime, offset)
  return { start, end }
}

export const router = createRouter()

router.get(
  '/today',
  authorize('attendance.self'),
  handle((req, res) => {
    const date = societyToday(req.user.societyId)
    const duty = todaysDuty(req.user)
    const record = findOne('attendance', (row) => row.staffId === req.user.id && row.date === date)
    sendData(res, {
      date,
      duty: duty ? presentAssignment(duty, req.user) : null,
      record: record ? present(record, req.user) : null,
      canCheckIn: !record?.checkInAt,
      canCheckOut: Boolean(record?.checkInAt && !record.checkOutAt),
    })
  }),
)

router.post(
  '/check-in',
  authorize('attendance.self'),
  handle((req, res) => {
    const { note } = validate(req.body, { note: { type: 'string', max: 300 } })
    const societyId = req.user.societyId
    const date = societyToday(societyId)
    if (findOne('attendance', (row) => row.staffId === req.user.id && row.date === date && row.checkInAt)) {
      throw conflict('You have already checked in today')
    }
    const duty = todaysDuty(req.user)
    const shift = duty ? findById('shifts', duty.shiftId) : null
    const stamp = nowIso()
    let status = 'present'
    let lateMinutes = 0
    if (shift) {
      const { start } = shiftBounds(societyId, date, shift)
      lateMinutes = Math.max(0, Math.round((Date.parse(stamp) - Date.parse(start)) / MINUTE_MS))
      if (lateMinutes > societySettings(societyId).lateGraceMinutes) status = 'late'
      else lateMinutes = 0
    }
    const record = {
      id: newId(),
      societyId,
      staffId: req.user.id,
      date,
      shiftId: shift?.id ?? null,
      assignmentId: duty?.id ?? null,
      checkInAt: stamp,
      checkOutAt: null,
      method: 'web',
      status,
      lateMinutes,
      overtimeMinutes: 0,
      note: note ?? (duty ? null : 'Checked in without a published duty'),
      corrections: [],
      createdAt: stamp,
      updatedAt: stamp,
      createdBy: req.user.id,
    }
    insert('attendance', record)
    save()
    sendData(res, present(record, req.user), 201)
  }),
)

router.post(
  '/check-out',
  authorize('attendance.self'),
  handle((req, res) => {
    const { note } = validate(req.body, { note: { type: 'string', max: 300 } })
    const open = findOne('attendance', (row) => row.staffId === req.user.id && row.checkInAt && !row.checkOutAt && Date.now() - Date.parse(row.checkInAt) < 20 * 60 * MINUTE_MS)
    if (!open) throw conflict('There is no open check-in to close')
    const stamp = nowIso()
    const shift = findById('shifts', open.shiftId)
    if (shift) {
      const { end } = shiftBounds(open.societyId, open.date, shift)
      const extra = Math.round((Date.parse(stamp) - Date.parse(end)) / MINUTE_MS)
      open.overtimeMinutes = extra > 15 ? extra : 0
    }
    Object.assign(open, { checkOutAt: stamp, note: note ?? open.note, updatedAt: stamp })
    save()
    sendData(res, present(open, req.user))
  }),
)

const ENTRY_SCHEMA = {
  staffId: { type: 'id', required: true, ref: 'users' },
  date: { type: 'date', required: true },
  status: { type: 'enum', required: true, values: ATTENDANCE_STATUSES },
  shiftId: { type: 'id', ref: 'shifts' },
  checkInAt: 'datetime',
  checkOutAt: 'datetime',
  note: { type: 'string', max: 300 },
}

router.post(
  '/',
  authorize('attendance.record'),
  handle((req, res) => {
    const input = validate(req.body, ENTRY_SCHEMA)
    if (!can(req.user, 'attendance.view.all') && !supervisedStaffIds(req.user).has(input.staffId)) {
      throw forbidden('You can only record attendance for your own team')
    }
    if (findOne('attendance', (row) => row.staffId === input.staffId && row.date === input.date)) {
      throw conflict('A record already exists for this date; use the correction endpoint')
    }
    if (input.checkInAt && input.checkOutAt && input.checkOutAt < input.checkInAt) throw fieldError('checkOutAt', 'must be after checkInAt')
    const stamp = nowIso()
    const record = { id: newId(), societyId: req.user.societyId, ...input, shiftId: input.shiftId ?? null, assignmentId: null, checkInAt: input.checkInAt ?? null, checkOutAt: input.checkOutAt ?? null, method: 'supervisor', lateMinutes: 0, overtimeMinutes: 0, note: input.note ?? null, corrections: [], createdAt: stamp, updatedAt: stamp, createdBy: req.user.id }
    insert('attendance', record)
    audit(req.user, 'attendance.recorded', 'attendance', record.id, { metadata: { staffId: input.staffId, date: input.date, status: input.status } })
    save()
    sendData(res, present(record, req.user), 201)
  }),
)

router.post(
  '/:id/correct',
  authorize('attendance.correct'),
  handle((req, res) => {
    const record = getVisible(attendanceDef, req.params.id, req.user)
    if (record.staffId === req.user.id) throw forbidden('You cannot correct your own attendance')
    const { reason, ...changes } = validate(req.body, {
      status: { type: 'enum', values: ATTENDANCE_STATUSES },
      checkInAt: 'datetime',
      checkOutAt: 'datetime',
      lateMinutes: { type: 'integer', min: 0 },
      overtimeMinutes: { type: 'integer', min: 0 },
      note: { type: 'string', max: 300 },
      reason: { type: 'string', required: true, min: 3, max: 500 },
    })
    const before = Object.fromEntries(Object.keys(changes).map((key) => [key, record[key] ?? null]))
    record.corrections = [...(record.corrections ?? []), { at: nowIso(), by: req.user.id, reason, before }]
    Object.assign(record, changes, { updatedAt: nowIso() })
    audit(req.user, 'attendance.corrected', 'attendance', record.id, { reason, changes: Object.fromEntries(Object.keys(changes).map((key) => [key, { from: before[key], to: changes[key] }])) })
    save()
    sendData(res, present(record, req.user))
  }),
)

registerCrud(router, attendanceDef)

import { findById, findOne } from '../core/db.js'
import { DEFAULT_UTC_OFFSET_MINUTES, localDate } from '../core/time.js'

export const DEFAULT_SOCIETY_SETTINGS = {
  reopenWindowDays: 7,
  emergencyAckMinutes: 10,
  lateGraceMinutes: 10,
  minRestHours: 8,
  escalation: {
    reminderAtPercent: 80,
    supervisorAfterMinutes: 0,
    adminAfterMinutes: 120,
    committeeAfterMinutes: 480,
  },
  workingHours: { start: '09:00', end: '18:00', days: [0, 1, 2, 3, 4, 6] },
}

export function getSociety(societyId) {
  return findById('societies', societyId)
}

export function societySettings(societyId) {
  const settings = getSociety(societyId)?.settings ?? {}
  return {
    ...DEFAULT_SOCIETY_SETTINGS,
    ...settings,
    escalation: { ...DEFAULT_SOCIETY_SETTINGS.escalation, ...settings.escalation },
  }
}

export function societyOffset(societyId) {
  return getSociety(societyId)?.utcOffsetMinutes ?? DEFAULT_UTC_OFFSET_MINUTES
}

export function societyToday(societyId) {
  return localDate(new Date().toISOString(), societyOffset(societyId))
}

export function slaRule(societyId, priority) {
  return findOne('sla-rules', (rule) => rule.societyId === societyId && rule.priority === priority)
}

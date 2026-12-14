import { authorize } from '../auth/middleware.js'
import { audit, diff } from '../core/audit.js'
import { createRouter } from '../core/crud.js'
import { save } from '../core/db.js'
import { handle, notFound, sendData } from '../core/http.js'
import { nowIso } from '../core/time.js'
import { validate } from '../core/validate.js'
import { getSociety } from '../domain/society.js'

const SETTINGS_SHAPE = {
  reopenWindowDays: { type: 'integer', min: 0, max: 60 },
  emergencyAckMinutes: { type: 'integer', min: 1, max: 120 },
  lateGraceMinutes: { type: 'integer', min: 0, max: 120 },
  minRestHours: { type: 'integer', min: 0, max: 24 },
  escalation: {
    type: 'object',
    shape: {
      reminderAtPercent: { type: 'integer', min: 10, max: 100 },
      supervisorAfterMinutes: { type: 'integer', min: 0 },
      adminAfterMinutes: { type: 'integer', min: 0 },
      committeeAfterMinutes: { type: 'integer', min: 0 },
    },
  },
  workingHours: {
    type: 'object',
    shape: {
      start: 'time',
      end: 'time',
      days: { type: 'array', of: { type: 'integer', min: 0, max: 6 }, unique: true },
    },
  },
}

const SOCIETY_SCHEMA = {
  name: { type: 'string', min: 2, max: 150 },
  nameBn: { type: 'string', max: 150 },
  address: { type: 'string', max: 300 },
  phone: 'phone',
  email: 'email',
  timezone: { type: 'string', max: 60 },
  utcOffsetMinutes: { type: 'integer', min: -720, max: 840 },
  defaultLanguage: { type: 'enum', values: ['en', 'bn'] },
  logoUrl: { type: 'string', max: 500 },
  settings: { type: 'object', shape: SETTINGS_SHAPE },
}

export const router = createRouter()

router.get(
  '/',
  handle((req, res) => {
    const society = getSociety(req.user.societyId)
    if (!society) throw notFound('Society not found')
    sendData(res, society)
  }),
)

router.patch(
  '/',
  authorize('society.manage'),
  handle((req, res) => {
    const society = getSociety(req.user.societyId)
    const changes = validate(req.body, SOCIETY_SCHEMA, { partial: true })
    const before = structuredClone(society)
    const { settings, ...rest } = changes

    Object.assign(society, rest)
    if (settings) {
      society.settings = {
        ...society.settings,
        ...settings,
        escalation: { ...society.settings?.escalation, ...settings.escalation },
        workingHours: { ...society.settings?.workingHours, ...settings.workingHours },
      }
    }
    society.updatedAt = nowIso()

    const changed = diff(before, society, Object.keys(changes))
    if (changed) audit(req.user, 'society.updated', 'society', society.id, { changes: changed })
    save()
    sendData(res, society)
  }),
)

import { createRouter } from '../core/crud.js'
import { findById, findOne, save } from '../core/db.js'
import { conflict, handle, sendData } from '../core/http.js'
import { nowIso } from '../core/time.js'
import { validate } from '../core/validate.js'
import { DEFAULT_PREFERENCES, LANGUAGES, THEME_MODES, THEME_PALETTES } from '../domain/preferences.js'
import { authUserView } from './auth.module.js'

const PREFERENCES_SCHEMA = {
  palette: { type: 'enum', values: THEME_PALETTES },
  mode: { type: 'enum', values: THEME_MODES },
  language: { type: 'enum', values: LANGUAGES },
  density: { type: 'enum', values: ['comfortable', 'compact'] },
  notifications: {
    type: 'object',
    shape: { inApp: 'boolean', email: 'boolean', push: 'boolean' },
  },
}

export const router = createRouter()

router.patch(
  '/',
  handle((req, res) => {
    const changes = validate(
      req.body,
      {
        name: { type: 'string', min: 2, max: 120 },
        phone: 'phone',
        avatarUrl: { type: 'string', max: 500 },
        language: { type: 'enum', values: LANGUAGES },
      },
      { partial: true },
    )
    const user = findById('users', req.user.id)
    if (changes.phone && findOne('users', (row) => row.id !== user.id && row.phone === changes.phone)) {
      throw conflict('Another account already uses this phone number', { field: 'phone' })
    }
    if (changes.language) user.preferences = { ...DEFAULT_PREFERENCES, ...user.preferences, language: changes.language }
    Object.assign(user, changes, { updatedAt: nowIso() })
    save()
    sendData(res, authUserView(user))
  }),
)

router.get(
  '/preferences',
  handle((req, res) => {
    const user = findById('users', req.user.id)
    sendData(res, { ...DEFAULT_PREFERENCES, ...user.preferences })
  }),
)

router.patch(
  '/preferences',
  handle((req, res) => {
    const changes = validate(req.body, PREFERENCES_SCHEMA, { partial: true })
    const user = findById('users', req.user.id)
    const current = { ...DEFAULT_PREFERENCES, ...user.preferences }
    user.preferences = {
      ...current,
      ...changes,
      notifications: { ...current.notifications, ...changes.notifications },
    }
    user.updatedAt = nowIso()
    save()
    sendData(res, user.preferences)
  }),
)

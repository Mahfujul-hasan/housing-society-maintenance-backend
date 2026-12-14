import express from 'express'

import { config } from './config.js'
import { authenticate } from './auth/middleware.js'
import { initDb } from './core/db.js'
import { errorHandler, notFoundHandler } from './core/http.js'
import { router as announcements } from './modules/announcements.module.js'
import { router as attendance } from './modules/attendance.module.js'
import { router as auth } from './modules/auth.module.js'
import { router as complaints } from './modules/complaints.module.js'
import { router as dashboard } from './modules/dashboard.module.js'
import { router as incidents } from './modules/incidents.module.js'
import { router as leave } from './modules/leave.module.js'
import {
  assetsRouter,
  blocksRouter,
  locationsRouter,
  membershipsRouter,
  propertiesRouter,
} from './modules/locations.module.js'
import { router as maintenance } from './modules/maintenance.module.js'
import { router as me } from './modules/me.module.js'
import { router as notifications } from './modules/notifications.module.js'
import { auditLogsRouter, jobsRouter, uploadsRouter } from './modules/platform.module.js'
import { router as reports } from './modules/reports.module.js'
import { permissionsRouter, router as roles } from './modules/roles.module.js'
import { router as rosters } from './modules/rosters.module.js'
import { emergencyContactsRouter, patrolChecklistsRouter, patrolRoundsRouter } from './modules/security.module.js'
import { categoriesRouter, slaRulesRouter } from './modules/settings.module.js'
import { router as society } from './modules/society.module.js'
import { router as staffMessages } from './modules/staff-messages.module.js'
import {
  departmentsRouter,
  shiftsRouter,
  skillsRouter,
  staffRouter,
  teamsRouter,
} from './modules/staff.module.js'
import { router as users } from './modules/users.module.js'
import { router as workOrders } from './modules/work-orders.module.js'

/** Every authenticated resource, by URL. Mirrors the planned NestJS modules (doc §14.2). */
const ROUTES = [
  ['/me', me],
  ['/society', society],
  ['/roles', roles],
  ['/permissions', permissionsRouter],
  ['/users', users],
  ['/blocks', blocksRouter],
  ['/locations', locationsRouter],
  ['/properties', propertiesRouter],
  ['/memberships', membershipsRouter],
  ['/assets', assetsRouter],
  ['/departments', departmentsRouter],
  ['/skills', skillsRouter],
  ['/teams', teamsRouter],
  ['/shifts', shiftsRouter],
  ['/staff', staffRouter],
  ['/complaint-categories', categoriesRouter],
  ['/sla-rules', slaRulesRouter],
  ['/complaints', complaints],
  ['/work-orders', workOrders],
  ['/maintenance-plans', maintenance],
  ['/rosters', rosters],
  ['/attendance', attendance],
  ['/leave-requests', leave],
  ['/announcements', announcements],
  ['/notifications', notifications],
  ['/staff-messages', staffMessages],
  ['/incidents', incidents],
  ['/patrol-checklists', patrolChecklistsRouter],
  ['/patrol-rounds', patrolRoundsRouter],
  ['/emergency-contacts', emergencyContactsRouter],
  ['/dashboard', dashboard],
  ['/reports', reports],
  ['/audit-logs', auditLogsRouter],
  ['/uploads', uploadsRouter],
  ['/jobs', jobsRouter],
]

export function buildApi(lowdb) {
  initDb(lowdb)
  const api = express.Router()

  if (config.delayMs > 0) {
    api.use((_req, _res, next) => setTimeout(next, config.delayMs))
  }

  api.get('/health', (_req, res) => res.json({ data: { status: 'ok', time: new Date().toISOString() } }))
  api.use('/auth', auth) // login/refresh/forgot are public; /me, /logout guard themselves
  api.use(authenticate)
  for (const [path, router] of ROUTES) api.use(path, router)

  api.use(notFoundHandler)
  api.use(errorHandler)
  return api
}

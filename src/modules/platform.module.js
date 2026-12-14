import fs from 'node:fs'
import path from 'node:path'

import multer from 'multer'

import { config } from '../config.js'
import { authorize } from '../auth/middleware.js'
import { createRouter, getVisible, registerCrud } from '../core/crud.js'
import { insert, save } from '../core/db.js'
import { HttpError, badRequest, handle, sendData } from '../core/http.js'
import { newId } from '../core/refs.js'
import { nowIso } from '../core/time.js'
import { validate } from '../core/validate.js'
import { JOBS, runJobs } from '../domain/jobs.js'

// ── Audit log (read-only, append-only) ──────────────────────────────────────
export const auditLogDef = {
  name: 'audit-logs',
  entity: 'audit_log',
  label: 'Audit entry',
  permissions: { read: 'audit.view' },
  filters: ['action', 'entityType', 'entityId', 'actorId', 'actorRole'],
  customFilters: { actionPrefix: (row, value) => row.action.startsWith(value) },
  search: ['action', 'actorName', 'reason'],
}
export const auditLogsRouter = registerCrud(createRouter(), auditLogDef)

// ── Uploads ─────────────────────────────────────────────────────────────────
fs.mkdirSync(config.uploadDir, { recursive: true })

const upload = multer({
  storage: multer.diskStorage({
    destination: config.uploadDir,
    filename: (_req, file, callback) => callback(null, `${newId()}${path.extname(file.originalname).toLowerCase().slice(0, 10)}`),
  }),
  limits: { fileSize: config.upload.maxBytes, files: 1 },
  fileFilter: (_req, file, callback) => {
    if (config.upload.allowedMimeTypes.includes(file.mimetype)) return callback(null, true)
    callback(new HttpError(415, `Unsupported file type: ${file.mimetype}`, { allowed: config.upload.allowedMimeTypes }))
  },
})

export const uploadDef = {
  name: 'uploads',
  entity: 'upload',
  label: 'Upload',
  permissions: { read: '*' },
  scope: (user) => (row) => row.uploaderId === user.id,
  hidden: ['storagePath'],
}

export const uploadsRouter = createRouter()
uploadsRouter.post(
  '/',
  upload.single('file'),
  handle((req, res) => {
    if (!req.file) throw badRequest('Send the file as multipart/form-data in a field named "file"')
    const record = {
      id: newId(),
      societyId: req.user.societyId,
      uploaderId: req.user.id,
      fileName: req.file.originalname,
      mimeType: req.file.mimetype,
      size: req.file.size,
      storagePath: `uploads/${req.file.filename}`,
      url: `${req.protocol}://${req.get('host')}/uploads/${req.file.filename}`,
      createdAt: nowIso(),
    }
    insert('uploads', record)
    save()
    const { storagePath: _hidden, ...output } = record
    sendData(res, output, 201)
  }),
)
uploadsRouter.get('/:id', handle((req, res) => {
  const { storagePath: _hidden, ...output } = getVisible(uploadDef, req.params.id, req.user)
  sendData(res, output)
}))

// ── Background jobs (manual trigger for demos and tests) ────────────────────
export const jobsRouter = createRouter()
jobsRouter.post(
  '/run',
  authorize('job.run'),
  handle((req, res) => {
    const { job } = validate(req.body, { job: { type: 'enum', values: [...Object.keys(JOBS), 'all'], default: 'all' } })
    sendData(res, runJobs(job === 'all' ? undefined : [job]))
  }),
)

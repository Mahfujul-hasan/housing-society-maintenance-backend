import express from 'express'

import { authorize } from '../auth/middleware.js'
import { audit, diff } from './audit.js'
import { findById, insert, removeById, save, table } from './db.js'
import { conflict, handle, notFound, sendData, sendEmpty, sendList } from './http.js'
import { presentWith } from './present.js'
import { runQuery } from './query.js'
import { newId } from './refs.js'
import { nowIso } from './time.js'
import { validate } from './validate.js'

export const createRouter = () => express.Router({ mergeParams: true })

/**
 * Resource definition used by the generic CRUD layer:
 *   name          collection key in db.json
 *   entity/label  audit entity type and human label for errors
 *   permissions   { read, create, update, delete } — permission(s) or undefined to disable
 *   scope(user)   returns a row predicate (record-level access) or null for all rows
 *   schema / updateSchema, filters, customFilters, search, searchText, dateField, defaultSort
 *   unique        fields that must be unique within a society
 *   hidden        fields never returned; present(row, viewer, { detail }) adds embeds
 *   softDelete, audit, global (not society-scoped), hooks: beforeCreate/afterCreate/beforeUpdate/afterUpdate/beforeDelete
 */
export function visibleRows(def, user) {
  const scope = def.scope?.(user) ?? null
  return table(def.name).filter(
    (row) => (def.global || row.societyId === user.societyId) && !row.deletedAt && (!scope || scope(row)),
  )
}

/** 404 (not 403) for records outside the caller's scope, so ids cannot be probed. */
export function getVisible(def, id, user) {
  const row = findById(def.name, id)
  const scope = def.scope?.(user) ?? null
  if (!row || row.deletedAt || (!def.global && row.societyId !== user.societyId) || (scope && !scope(row))) {
    throw notFound(`${def.label ?? 'Record'} not found`)
  }
  return row
}

export function assertUnique(def, record, excludeId = null) {
  for (const field of def.unique ?? []) {
    const value = record[field]
    if (value == null || value === '') continue
    const clash = table(def.name).some(
      (row) =>
        row.id !== excludeId &&
        !row.deletedAt &&
        (def.global || row.societyId === record.societyId) &&
        String(row[field]).toLowerCase() === String(value).toLowerCase(),
    )
    if (clash) throw conflict(`${def.label ?? 'Record'} with this ${field} already exists`, { field })
  }
}

export function listHandler(def) {
  return handle((req, res) => {
    const { data, meta } = runQuery(visibleRows(def, req.user), req.query, def, { user: req.user })
    sendList(res, data.map((row) => presentWith(def, row, req.user)), meta)
  })
}

export function registerCrud(router, def) {
  const permissions = def.permissions ?? {}

  if (permissions.read) {
    router.get('/', authorize(permissions.read), listHandler(def))
    router.get(
      '/:id',
      authorize(permissions.read),
      handle((req, res) => {
        const row = getVisible(def, req.params.id, req.user)
        sendData(res, presentWith(def, row, req.user, { detail: true }))
      }),
    )
  }

  if (permissions.create) {
    router.post(
      '/',
      authorize(permissions.create),
      handle((req, res) => {
        const input = validate(req.body, def.schema)
        const stamp = nowIso()
        let record = {
          id: newId(),
          ...(def.global ? {} : { societyId: req.user.societyId }),
          ...(def.defaults?.() ?? {}),
          ...input,
          createdAt: stamp,
          updatedAt: stamp,
          createdBy: req.user.id,
        }
        record = def.beforeCreate?.(record, req) ?? record
        assertUnique(def, record)
        insert(def.name, record)
        def.afterCreate?.(record, req)
        if (def.audit) audit(req.user, `${def.entity}.created`, def.entity, record.id)
        save()
        sendData(res, presentWith(def, record, req.user, { detail: true }), 201)
      }),
    )
  }

  if (permissions.update) {
    router.patch(
      '/:id',
      authorize(permissions.update),
      handle((req, res) => {
        const record = getVisible(def, req.params.id, req.user)
        let changes = validate(req.body, def.updateSchema ?? def.schema, { partial: true })
        changes = def.beforeUpdate?.(changes, record, req) ?? changes
        assertUnique(def, { ...record, ...changes }, record.id)
        const before = structuredClone(record)
        Object.assign(record, changes, { updatedAt: nowIso(), updatedBy: req.user.id })
        if (def.audit) {
          const changed = diff(before, record, Object.keys(changes))
          if (changed) audit(req.user, `${def.entity}.updated`, def.entity, record.id, { changes: changed })
        }
        def.afterUpdate?.(record, before, req)
        save()
        sendData(res, presentWith(def, record, req.user, { detail: true }))
      }),
    )
  }

  if (permissions.delete) {
    router.delete(
      '/:id',
      authorize(permissions.delete),
      handle((req, res) => {
        const record = getVisible(def, req.params.id, req.user)
        def.beforeDelete?.(record, req)
        if (def.softDelete) {
          Object.assign(record, { isActive: false, deletedAt: nowIso(), deletedBy: req.user.id })
        } else {
          removeById(def.name, record.id)
        }
        if (def.audit) audit(req.user, `${def.entity}.deleted`, def.entity, record.id)
        save()
        sendEmpty(res)
      }),
    )
  }

  return router
}

export function crudRouter(def) {
  return registerCrud(createRouter(), def)
}

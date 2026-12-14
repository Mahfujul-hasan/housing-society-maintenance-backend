import { can } from '../auth/context.js'
import { authorize } from '../auth/middleware.js'
import { RESIDENT_ROLES, WORKFORCE_ROLES } from '../auth/permissions.js'
import { audit } from '../core/audit.js'
import { ATTACHMENT_IDS_RULE, resolveAttachments } from '../core/attachments.js'
import { createRouter, getVisible, registerCrud } from '../core/crud.js'
import { filter, findById, findOne, insert, save } from '../core/db.js'
import { conflict, fieldError, forbidden, handle, sendData } from '../core/http.js'
import { notify } from '../core/notify.js'
import { userSummary } from '../core/present.js'
import { newId } from '../core/refs.js'
import { nowIso } from '../core/time.js'
import { validate } from '../core/validate.js'

export const AUDIENCE_TYPES = ['everyone', 'all_staff', 'all_residents', 'roles', 'teams', 'blocks', 'users']

function propertyBlocks(userId) {
  return filter('memberships', (row) => row.userId === userId && row.status === 'active').map((row) => findById('properties', row.propertyId)?.blockId)
}

export function audienceIncludes(audience, user) {
  const ids = audience.ids ?? []
  switch (audience.type) {
    case 'everyone':
      return true
    case 'all_staff':
      return WORKFORCE_ROLES.includes(user.role)
    case 'all_residents':
      return RESIDENT_ROLES.includes(user.role)
    case 'roles':
      return ids.includes(user.role)
    case 'teams':
      return Boolean(user.teamId) && ids.includes(user.teamId)
    case 'blocks':
      return [...(user.zoneIds ?? []), ...propertyBlocks(user.id)].some((blockId) => ids.includes(blockId))
    case 'users':
      return ids.includes(user.id)
    default:
      return false
  }
}

function audienceUserIds(announcement) {
  return filter('users', (user) => user.societyId === announcement.societyId && user.status === 'active')
    .filter((user) => {
      const profile = findOne('staff-profiles', (row) => row.userId === user.id && !row.deletedAt)
      return audienceIncludes(announcement.audience, { id: user.id, role: user.role, teamId: profile?.teamId ?? null, zoneIds: profile?.zoneIds ?? [] })
    })
    .map((user) => user.id)
}

const isLive = (row, now = Date.now()) =>
  row.status === 'published' && Date.parse(row.effectiveAt) <= now && (!row.expiresAt || Date.parse(row.expiresAt) > now)

export const announcementDef = {
  name: 'announcements',
  entity: 'announcement',
  label: 'Announcement',
  permissions: {
    read: ['announcement.view', 'announcement.manage'],
    create: 'announcement.manage',
    update: 'announcement.manage',
    delete: 'announcement.manage',
  },
  scope: (user) => (can(user, 'announcement.manage') ? null : (row) => isLive(row) && audienceIncludes(row.audience, user)),
  filters: ['status', 'priority', 'requiresAck'],
  customFilters: {
    audienceType: (row, value) => value.split(',').includes(row.audience.type),
    live: (row, value) => isLive(row) === (value === 'true'),
    /** Needs my acknowledgement: requires ack, is addressed to me, and I have not acknowledged it. */
    unacknowledged: (row, value, { user }) =>
      value !== 'true' ||
      (row.requiresAck && audienceIncludes(row.audience, user) && !findOne('announcement-acks', (ack) => ack.announcementId === row.id && ack.userId === user.id)),
  },
  search: ['title', 'titleBn', 'body', 'bodyBn'],
  dateField: 'effectiveAt',
  defaultSort: '-effectiveAt',
  audit: true,
  schema: {
    title: { type: 'string', required: true, min: 3, max: 150 },
    titleBn: { type: 'string', max: 150 },
    body: { type: 'text', required: true, min: 3, max: 5000 },
    bodyBn: { type: 'text', max: 5000 },
    audience: {
      type: 'object',
      required: true,
      shape: {
        type: { type: 'enum', required: true, values: AUDIENCE_TYPES },
        ids: { type: 'array', of: { type: 'string' }, unique: true, default: [] },
      },
    },
    priority: { type: 'enum', values: ['normal', 'important', 'emergency'], default: 'normal' },
    requiresAck: { type: 'boolean', default: false },
    effectiveAt: 'datetime',
    expiresAt: 'datetime',
    attachmentIds: ATTACHMENT_IDS_RULE,
  },
  beforeCreate: (record, req) => {
    const { attachmentIds, ...rest } = record
    if (rest.expiresAt && rest.effectiveAt && rest.expiresAt <= rest.effectiveAt) throw fieldError('expiresAt', 'must be after effectiveAt')
    if (['roles', 'teams', 'blocks', 'users'].includes(rest.audience.type) && !rest.audience.ids.length) {
      throw fieldError('audience.ids', 'select at least one recipient group')
    }
    return { ...rest, attachments: resolveAttachments(attachmentIds, req.user), status: 'draft', publishedAt: null, publishedBy: null, effectiveAt: rest.effectiveAt ?? null, expiresAt: rest.expiresAt ?? null }
  },
  beforeUpdate: (changes, record, req) => {
    if (record.status !== 'draft') throw conflict('Only draft announcements can be edited')
    const { attachmentIds, ...rest } = changes
    if (attachmentIds) rest.attachments = resolveAttachments(attachmentIds, req.user)
    return rest
  },
  beforeDelete: (record) => {
    if (record.status !== 'draft') throw conflict('Published announcements are archived, not deleted')
  },
  present: (announcement, viewer) => {
    const acks = filter('announcement-acks', (row) => row.announcementId === announcement.id)
    const myAck = acks.find((row) => row.userId === viewer.id)
    const output = {
      ...announcement,
      author: userSummary(announcement.createdBy, viewer),
      isLive: isLive(announcement),
      acknowledgedAt: myAck?.acknowledgedAt ?? null,
    }
    if (can(viewer, 'announcement.manage')) output.acknowledgementCount = acks.length
    return output
  },
}

const present = (row, user) => announcementDef.present({ ...row }, user)
const load = (req) => getVisible(announcementDef, req.params.id, req.user)

export const router = createRouter()

router.post(
  '/:id/publish',
  authorize('announcement.manage'),
  handle((req, res) => {
    const announcement = load(req)
    if (announcement.status !== 'draft') throw conflict('Only drafts can be published')
    const stamp = nowIso()
    Object.assign(announcement, { status: 'published', publishedAt: stamp, publishedBy: req.user.id, effectiveAt: announcement.effectiveAt ?? stamp, updatedAt: stamp })
    const recipients = audienceUserIds(announcement)
    announcement.recipientCount = recipients.length
    notify(recipients, {
      societyId: announcement.societyId,
      type: announcement.priority === 'emergency' ? 'announcement.emergency' : 'announcement.published',
      params: { title: announcement.title, titleBn: announcement.titleBn ?? null },
      entityType: 'announcement',
      entityId: announcement.id,
      priority: { emergency: 'critical', important: 'important' }[announcement.priority] ?? 'normal',
      actorId: req.user.id,
    })
    audit(req.user, 'announcement.published', 'announcement', announcement.id, { metadata: { recipients: recipients.length } })
    save()
    sendData(res, present(announcement, req.user))
  }),
)

router.post(
  '/:id/archive',
  authorize('announcement.manage'),
  handle((req, res) => {
    const announcement = load(req)
    if (announcement.status !== 'published') throw conflict('Only published announcements can be archived')
    Object.assign(announcement, { status: 'archived', updatedAt: nowIso() })
    audit(req.user, 'announcement.archived', 'announcement', announcement.id)
    save()
    sendData(res, present(announcement, req.user))
  }),
)

router.post(
  '/:id/acknowledge',
  authorize('announcement.view', 'announcement.manage'),
  handle((req, res) => {
    const announcement = load(req)
    if (!isLive(announcement)) throw conflict('This announcement is not active')
    if (!announcement.requiresAck) throw conflict('This announcement does not require acknowledgement')
    if (!audienceIncludes(announcement.audience, req.user)) throw forbidden('This announcement is not addressed to you')
    if (!findOne('announcement-acks', (row) => row.announcementId === announcement.id && row.userId === req.user.id)) {
      insert('announcement-acks', { id: newId(), societyId: announcement.societyId, announcementId: announcement.id, userId: req.user.id, acknowledgedAt: nowIso() })
      save()
    }
    sendData(res, present(announcement, req.user))
  }),
)

router.get(
  '/:id/acknowledgements',
  authorize('announcement.manage'),
  handle((req, res) => {
    const announcement = load(req)
    const acks = new Map(filter('announcement-acks', (row) => row.announcementId === announcement.id).map((row) => [row.userId, row.acknowledgedAt]))
    const recipients = audienceUserIds(announcement).map((userId) => ({ user: userSummary(userId, req.user), acknowledgedAt: acks.get(userId) ?? null }))
    sendData(res, {
      total: recipients.length,
      acknowledged: recipients.filter((row) => row.acknowledgedAt).length,
      recipients,
    })
  }),
)

registerCrud(router, announcementDef)

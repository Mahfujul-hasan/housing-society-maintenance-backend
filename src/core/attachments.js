import { findById } from './db.js'
import { fieldError } from './http.js'

export const ATTACHMENT_IDS_RULE = { type: 'array', of: { type: 'id' }, max: 10, unique: true }

/**
 * Clients upload files first (`POST /uploads`) and then reference them by id.
 * Returns the denormalised attachment cards stored on the parent record.
 */
export function resolveAttachments(ids, user, field = 'attachmentIds') {
  return (ids ?? []).map((id) => {
    const upload = findById('uploads', id)
    if (!upload || upload.societyId !== user.societyId) {
      throw fieldError(field, `upload ${id} does not exist`)
    }
    return {
      id: upload.id,
      url: upload.url,
      fileName: upload.fileName,
      mimeType: upload.mimeType,
      size: upload.size,
    }
  })
}

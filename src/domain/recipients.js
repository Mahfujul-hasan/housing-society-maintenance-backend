import { filter, findById } from '../core/db.js'

function activeUsers(societyId, predicate) {
  return filter('users', (user) => user.societyId === societyId && user.status === 'active' && predicate(user))
}

export function usersWithPermission(societyId, permission) {
  const roles = new Set(
    filter('roles', (role) => role.societyId === societyId && role.permissions.includes(permission)).map(
      (role) => role.code,
    ),
  )
  return activeUsers(societyId, (user) => roles.has(user.role)).map((user) => user.id)
}

export function usersWithRoles(societyId, roles) {
  return activeUsers(societyId, (user) => roles.includes(user.role)).map((user) => user.id)
}

/** Block's named supervisor plus supervisors whose staff profile covers the block. */
export function supervisorsForBlock(societyId, blockId) {
  if (!blockId) return usersWithRoles(societyId, ['supervisor'])
  const block = findById('blocks', blockId)
  const zoneSupervisors = filter(
    'staff-profiles',
    (profile) => !profile.deletedAt && profile.zoneIds?.includes(blockId),
  )
    .map((profile) => findById('users', profile.userId))
    .filter((user) => user?.role === 'supervisor' && user.status === 'active')
    .map((user) => user.id)
  return [...new Set([block?.supervisorId, ...zoneSupervisors].filter(Boolean))]
}

export function defaultSupervisorForBlock(societyId, blockId) {
  return supervisorsForBlock(societyId, blockId)[0] ?? null
}

/** Admins = anyone allowed to reject complaints (Society Admin by default). */
export const adminIds = (societyId) => usersWithPermission(societyId, 'complaint.reject')

export function supervisorOfStaff(userId) {
  const profile = filter('staff-profiles', (row) => row.userId === userId && !row.deletedAt)[0]
  if (!profile) return null
  if (profile.supervisorId) return profile.supervisorId
  return profile.teamId ? (findById('teams', profile.teamId)?.supervisorId ?? null) : null
}

import { filter, findOne } from '../core/db.js'

/**
 * Everything authorization needs about the caller, resolved once per request.
 * Record-level scoping (zones, owned properties, supervised staff) lives here
 * so every module applies the same rules.
 */
export function buildAuthContext(user) {
  const role = findOne('roles', (row) => row.societyId === user.societyId && row.code === user.role)
  const staffProfile = findOne('staff-profiles', (row) => row.userId === user.id && !row.deletedAt)
  const memberships = filter('memberships', (row) => row.userId === user.id && row.status === 'active')

  return {
    id: user.id,
    societyId: user.societyId,
    role: user.role,
    name: user.name,
    permissions: new Set(role?.permissions ?? []),
    staffProfileId: staffProfile?.id ?? null,
    teamId: staffProfile?.teamId ?? null,
    zoneIds: staffProfile?.zoneIds ?? [],
    propertyIds: memberships.map((row) => row.propertyId),
    ownedPropertyIds: memberships.filter((row) => row.relationship === 'owner').map((row) => row.propertyId),
  }
}

export const can = (user, permission) => user.permissions.has(permission)

export const canAny = (user, permissions) =>
  [].concat(permissions).some((permission) => user.permissions.has(permission))

/** Staff whose profile names this user as supervisor, or who belong to a team they lead. */
export function supervisedStaffIds(user) {
  const ledTeamIds = new Set(
    filter('teams', (team) => team.supervisorId === user.id && !team.deletedAt).map((team) => team.id),
  )
  return new Set(
    filter(
      'staff-profiles',
      (profile) =>
        !profile.deletedAt && (profile.supervisorId === user.id || ledTeamIds.has(profile.teamId)),
    ).map((profile) => profile.userId),
  )
}

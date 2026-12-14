import { conflict } from './http.js'

/** Throws 409 when `from -> to` is not an allowed transition in `machine`. */
export function assertTransition(machine, from, to, entity) {
  if (!machine[from]?.includes(to)) {
    throw conflict(`Cannot move ${entity} from "${from}" to "${to}"`, {
      from,
      to,
      allowed: machine[from] ?? [],
    })
  }
}

export function assertStatus(record, allowed, entity, action) {
  if (!allowed.includes(record.status)) {
    throw conflict(`Cannot ${action} a ${entity} that is "${record.status}"`, {
      status: record.status,
      allowed,
    })
  }
}

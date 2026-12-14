export const MINUTE_MS = 60_000
export const HOUR_MS = 60 * MINUTE_MS
export const DAY_MS = 24 * HOUR_MS

/** Asia/Dhaka (UTC+6, no DST). Societies may override via `utcOffsetMinutes`. */
export const DEFAULT_UTC_OFFSET_MINUTES = 360

export const nowIso = () => new Date().toISOString()

export const addMinutes = (iso, minutes) =>
  new Date(Date.parse(iso) + minutes * MINUTE_MS).toISOString()

export const minutesBetween = (fromIso, toIso) =>
  Math.round((Date.parse(toIso) - Date.parse(fromIso)) / MINUTE_MS)

/** Society-local calendar date (YYYY-MM-DD) for an instant. */
export function localDate(iso = nowIso(), offsetMinutes = DEFAULT_UTC_OFFSET_MINUTES) {
  return new Date(Date.parse(iso) + offsetMinutes * MINUTE_MS).toISOString().slice(0, 10)
}

/** Converts a society-local date + HH:mm into a UTC ISO instant. */
export function localToIso(date, time, offsetMinutes = DEFAULT_UTC_OFFSET_MINUTES) {
  const [hours, minutes] = time.split(':').map(Number)
  const utc = Date.parse(`${date}T00:00:00Z`) + (hours * 60 + minutes - offsetMinutes) * MINUTE_MS
  return new Date(utc).toISOString()
}

export function addDays(date, days) {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10)
}

export function dayOfWeek(date) {
  return new Date(`${date}T00:00:00Z`).getUTCDay()
}

export function eachDate(start, end) {
  const dates = []
  for (let date = start; date <= end; date = addDays(date, 1)) dates.push(date)
  return dates
}

export function daysInclusive(start, end) {
  return Math.round((Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / DAY_MS) + 1
}

/** Inclusive overlap of two YYYY-MM-DD ranges. */
export const dateRangesOverlap = (aStart, aEnd, bStart, bEnd) => aStart <= bEnd && bStart <= aEnd

export const timeToMinutes = (time) => {
  const [hours, minutes] = time.split(':').map(Number)
  return hours * 60 + minutes
}

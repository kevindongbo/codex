export const DAY_MS = 86400000
const BEIJING_OFFSET_MS = 8 * 3600000

export function beijingDay(ms) {
  return new Date(ms + BEIJING_OFFSET_MS).toISOString().slice(0, 10)
}

export function beijingDayStart(day) {
  return Date.parse(day + 'T00:00:00+08:00')
}

export function calendarDays(from, to) {
  const dates = []
  const end = beijingDayStart(to)
  for (let at = beijingDayStart(from); at <= end; at += DAY_MS) dates.push(beijingDay(at))
  return dates
}

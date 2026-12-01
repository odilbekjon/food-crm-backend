export const round3 = (value: number) => Math.round(value * 1000) / 1000

/** Do'kon vaqt mintaqasidagi bugungi sana (YYYY-MM-DD). Server UTC'da ishlasa ham "bugun" to'g'ri chiqadi. */
export function todayISO(now: Date, timezone: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now)
}

/** YYYY-MM-DD ga kun qo'shadi (vaqt mintaqasidan mustaqil kalendar hisobi). */
export function addDaysISO(date: string, days: number): string {
  const [year, month, day] = date.split('-').map(Number) as [number, number, number]
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10)
}

/**
 * Berilgan kalendar sanani (do'kon vaqt mintaqasida) hozirgi soat bilan birlashtirib UTC vaqtga aylantiradi.
 * Orqa sana bilan kiritilgan xarid ham o'sha kunning amaldagi vaqtida yoziladi.
 */
export function dateWithCurrentTime(date: string, now: Date, timezone: string): Date {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: timezone,
    hour12: false,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(now)
  const get = (type: string) => Number(parts.find((part) => part.type === type)?.value ?? 0)
  const wallAsUtc = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour') % 24, get('minute'), get('second'))
  const offset = wallAsUtc - Math.floor(now.getTime() / 1000) * 1000
  const [year, month, day] = date.split('-').map(Number) as [number, number, number]
  return new Date(Date.UTC(year, month - 1, day, get('hour') % 24, get('minute'), get('second')) - offset)
}

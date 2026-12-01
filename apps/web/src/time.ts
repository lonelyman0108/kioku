import { intlLocale, t, type WebMessageKey } from './i18n'

const pad = (n: number) => String(n).padStart(2, '0')
const WEEKDAY_KEYS: readonly WebMessageKey[] = [
  'time.weekday.0',
  'time.weekday.1',
  'time.weekday.2',
  'time.weekday.3',
  'time.weekday.4',
  'time.weekday.5',
  'time.weekday.6',
]
const HOUR_MS = 3_600_000
const DREAM_CRON_OFFSET_MS = 41 * 60_000

// 统一定时整理周期文案：24 小时内及整 24 小时展示为小时，超过 24 小时的整天展示为天
export function formatScheduleInterval(hours: number): string {
  if (!Number.isFinite(hours) || hours < 1) return ''
  if (hours > 24 && hours % 24 === 0) {
    return t('time.interval.days', { count: hours / 24 })
  }
  if (hours === 1) return t('time.interval.hourOne')
  return t('time.interval.hours', { count: hours })
}

// 格式化计划执行时间：当日/次日/一周内按本地日历展示「今日/明日/周几 HH:mm」，更远回落到短日期
export function formatScheduledTime(iso: string, now: Date = new Date()): string {
  const target = new Date(iso)
  if (Number.isNaN(target.getTime())) return ''
  if (target.getTime() < now.getTime()) return t('time.scheduled.soon')
  const clock = `${pad(target.getHours())}:${pad(target.getMinutes())}`
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  const targetStart = new Date(target.getFullYear(), target.getMonth(), target.getDate()).getTime()
  const dayDiff = Math.round((targetStart - todayStart) / 86_400_000)
  if (dayDiff === 0) return t('time.scheduled.today', { clock })
  if (dayDiff === 1) return t('time.scheduled.tomorrow', { clock })
  if (dayDiff > 1 && dayDiff < 7) {
    return t('time.scheduled.weekday', { weekday: t(WEEKDAY_KEYS[target.getDay()]!), clock })
  }
  return formatShort(iso, now)
}

// 与后端每小时第 41 分巡检节拍保持一致，用于定时计划页编辑未保存草稿时实时预估
export function estimateNextDreamRunAt(
  lastRunAt: string | null,
  intervalHours: number,
  now: Date = new Date(),
): string | null {
  if (!Number.isFinite(intervalHours) || intervalHours < 1) return null
  const nowMs = now.getTime()
  if (!Number.isFinite(nowMs)) return null
  const lastMs = lastRunAt ? Date.parse(lastRunAt) : Number.NaN
  const targetMs = Number.isFinite(lastMs)
    ? Math.max(nowMs, lastMs + intervalHours * HOUR_MS)
    : nowMs
  const hourStart = Math.floor(targetMs / HOUR_MS) * HOUR_MS
  const candidate = hourStart + DREAM_CRON_OFFSET_MS
  return new Date(candidate >= targetMs ? candidate : candidate + HOUR_MS).toISOString()
}

// 本地日期，例如 2026-10-31
export const localDate = (d: Date) =>
  `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`

// 界面里显示的相对时间：一周之内说「几分钟前」「几天前」，更早的给日期
export function formatRelative(iso: string, now: Date = new Date()): string {
  const then = new Date(iso)
  const seconds = Math.round((now.getTime() - then.getTime()) / 1000)
  if (seconds < 60) return t('time.relative.justNow')
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return t('time.relative.minutesAgo', { count: minutes })
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return t('time.relative.hoursAgo', { count: hours })
  const days = Math.floor(hours / 24)
  if (days < 7) return t('time.relative.daysAgo', { count: days })
  return localDate(then)
}

export function formatTime(iso: string): string {
  return new Date(iso).toLocaleString(intlLocale.value)
}

// 列表里放得下的本地时间：今年的不写年份，例如 10-31 18:00
export function formatShort(iso: string, now: Date = new Date()): string {
  const d = new Date(iso)
  const day = `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
  return d.getFullYear() === now.getFullYear() ? day : `${d.getFullYear()}-${day}`
}

// 按真实时间戳排序后格式化起止时间范围，避免跨年字符串排序倒置
export function formatShortRange(isos: readonly string[], now: Date = new Date()): string | null {
  const timestamps = isos
    .map((iso) => Date.parse(iso))
    .filter((ts) => Number.isFinite(ts))
    .sort((a, b) => a - b)
  if (!timestamps.length) return null
  const first = formatShort(new Date(timestamps[0]!).toISOString(), now)
  const last = formatShort(new Date(timestamps.at(-1)!).toISOString(), now)
  return first === last ? first : `${first} – ${last}`
}

// 按天分组的列表里一行的时间：本地时间的时和分
export function formatClock(iso: string): string {
  const d = new Date(iso)
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`
}

// datetime-local 输入框的值：本地时间，精确到分钟，没有时区（YYYY-MM-DDTHH:mm）
export function toLocalInput(iso: string): string {
  const d = new Date(iso)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

// 服务端要求有效到比现在晚至少这么久
const MIN_VALIDITY_MS = 60_000

// 有效到最早能选的时间：输入框只到分钟（秒被截掉），所以再多留一分钟。表单开着的时候时间在走，
// 用到之前（聚焦选择器、提交）重新算
export function earliestValidTo(now: Date = new Date()): string {
  return toLocalInput(new Date(now.getTime() + MIN_VALIDITY_MS + 60_000).toISOString())
}

// 输入框里的有效到离现在不到一分钟，服务端会拒绝；没填完整的不算
export function validToTooSoon(value: string, now: Date = new Date()): boolean {
  const at = fromLocalInput(value)
  return at !== null && new Date(at).getTime() < now.getTime() + MIN_VALIDITY_MS
}

// 输入框里的本地时间换成带时区的 ISO 时间（接口要带时区的写法）；没填完整时为 null
export function fromLocalInput(value: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(value)) return null
  // 没有时区的日期时间按本地时间解析
  const d = new Date(value)
  return Number.isNaN(d.getTime()) ? null : d.toISOString()
}

// 有效到已经过去：这条记忆过期了，不再召回、不进 boot
export function isExpired(validTo: string | null, now: Date = new Date()): boolean {
  return validTo !== null && new Date(validTo).getTime() <= now.getTime()
}

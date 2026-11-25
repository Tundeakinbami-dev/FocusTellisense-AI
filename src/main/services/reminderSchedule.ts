export interface ReminderSettings {
  enabled: boolean
  time: string // 24-hour local time "HH:MM", defaults to "13:00"
  snoozedUntil: number | null // Epoch ms timestamp when snoozed
  lastTriggeredDate: string | null // Local "YYYY-MM-DD" of the last non-snooze trigger
}

export interface ReminderStatus {
  settings: ReminderSettings
  nextTriggerAt: number | null
  notificationsSupported: boolean
  activePrompt: boolean
  missedToday?: boolean
}

export const DEFAULT_REMINDER_TIME = '13:00'
export const SNOOZE_DURATION_MS = 15 * 60 * 1000

export function createDefaultReminderSettings(): ReminderSettings {
  return {
    enabled: true,
    time: DEFAULT_REMINDER_TIME,
    snoozedUntil: null,
    lastTriggeredDate: null
  }
}

/**
 * Formats a Date into local calendar YYYY-MM-DD.
 */
export function formatLocalDate(date: Date): string {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

/**
 * Parses and validates a 24-hour "HH:MM" time string.
 */
export function parseTimeString(timeStr: string): { hours: number; minutes: number } {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(timeStr.trim())
  if (!match) {
    throw new Error('Reminder time must use 24-hour HH:MM format (00:00 to 23:59).')
  }
  return {
    hours: Number(match[1]),
    minutes: Number(match[2])
  }
}

/**
 * Validates and merges partial settings updates safely.
 */
export function normalizeReminderSettings(
  raw: unknown,
  fallback: ReminderSettings = createDefaultReminderSettings()
): ReminderSettings {
  if (!raw || typeof raw !== 'object') {
    return { ...fallback }
  }
  const obj = raw as Record<string, unknown>

  const enabled = typeof obj.enabled === 'boolean' ? obj.enabled : fallback.enabled

  let time = fallback.time
  if (typeof obj.time === 'string') {
    const parsed = parseTimeString(obj.time)
    time = `${String(parsed.hours).padStart(2, '0')}:${String(parsed.minutes).padStart(2, '0')}`
  }

  const snoozedUntil =
    typeof obj.snoozedUntil === 'number' && Number.isFinite(obj.snoozedUntil)
      ? obj.snoozedUntil
      : obj.snoozedUntil === null
        ? null
        : fallback.snoozedUntil

  const lastTriggeredDate =
    typeof obj.lastTriggeredDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(obj.lastTriggeredDate)
      ? obj.lastTriggeredDate
      : obj.lastTriggeredDate === null
        ? null
        : fallback.lastTriggeredDate

  return {
    enabled,
    time,
    snoozedUntil,
    lastTriggeredDate
  }
}

/**
 * Computes the next local trigger timestamp (epoch ms), or null if reminders are disabled.
 * Guarantees no duplicate daily trigger on restart when today's reminder has already fired.
 */
export function calculateNextTriggerTimestamp(
  settings: ReminderSettings,
  nowMs: number = Date.now()
): number | null {
  if (!settings.enabled) {
    return null
  }

  if (settings.snoozedUntil != null && settings.snoozedUntil > nowMs) {
    return settings.snoozedUntil
  }

  const { hours, minutes } = parseTimeString(settings.time)
  const now = new Date(nowMs)
  const todayStr = formatLocalDate(now)

  const candidate = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hours, minutes, 0, 0)

  // Advance to tomorrow if today's time already passed OR already fired today
  if (candidate.getTime() <= nowMs || settings.lastTriggeredDate === todayStr) {
    candidate.setDate(candidate.getDate() + 1)
  }

  return candidate.getTime()
}

/**
 * Checks whether today's scheduled reminder time elapsed while asleep or closed
 * without yet having been acknowledged/triggered today.
 */
export function hasMissedReminderToday(
  settings: ReminderSettings,
  nowMs: number = Date.now()
): boolean {
  if (!settings.enabled) {
    return false
  }
  if (settings.snoozedUntil != null && settings.snoozedUntil > nowMs) {
    return false
  }
  const now = new Date(nowMs)
  const todayStr = formatLocalDate(now)
  if (settings.lastTriggeredDate === todayStr) {
    return false
  }
  const { hours, minutes } = parseTimeString(settings.time)
  const todayScheduled = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate(),
    hours,
    minutes,
    0,
    0
  )
  return nowMs > todayScheduled.getTime()
}

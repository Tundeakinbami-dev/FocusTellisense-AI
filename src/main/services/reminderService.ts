import { app } from 'electron'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs'
import { dirname, join } from 'path'
import { NotificationService } from './notificationService'
import {
  ReminderSettings,
  ReminderStatus,
  SNOOZE_DURATION_MS,
  calculateNextTriggerTimestamp,
  createDefaultReminderSettings,
  formatLocalDate,
  hasMissedReminderToday,
  normalizeReminderSettings
} from './reminderSchedule'

export interface ReminderServiceCallbacks {
  onStatusChanged: (status: ReminderStatus) => void
  onOpenRequested: () => void
}

const MAX_TIMEOUT_MS = 2_147_483_647 // 32-bit signed int limit for setTimeout
const DRIFT_CHECK_INTERVAL_MS = 60_000 // Guard against system clock / DST / timezone changes

export class ReminderService {
  private settings: ReminderSettings
  private timeoutId: NodeJS.Timeout | null = null
  private driftCheckId: NodeJS.Timeout | null = null
  private lastKnownTzOffsetMin: number = new Date().getTimezoneOffset()
  private nextTriggerAt: number | null = null
  private activePrompt = false
  private missedToday = false
  private readonly settingsPath: string
  private readonly notificationService: NotificationService
  private readonly callbacks: ReminderServiceCallbacks

  constructor(
    callbacks: ReminderServiceCallbacks,
    notificationService = new NotificationService()
  ) {
    this.callbacks = callbacks
    this.notificationService = notificationService
    this.settingsPath = join(app.getPath('userData'), 'reminder-settings.json')
    this.settings = this.loadSettings()
  }

  private loadSettings(): ReminderSettings {
    try {
      if (!existsSync(this.settingsPath)) {
        return createDefaultReminderSettings()
      }
      const rawText = readFileSync(this.settingsPath, 'utf-8')
      const parsed = JSON.parse(rawText) as unknown
      return normalizeReminderSettings(parsed)
    } catch {
      return createDefaultReminderSettings()
    }
  }

  private saveSettings(): void {
    try {
      const dir = dirname(this.settingsPath)
      if (!existsSync(dir)) {
        mkdirSync(dir, { recursive: true })
      }
      writeFileSync(this.settingsPath, JSON.stringify(this.settings, null, 2), 'utf-8')
    } catch (error) {
      console.error('[Reminders] Failed to persist reminder settings:', error)
    }
  }

  public getStatus(): ReminderStatus {
    return {
      settings: { ...this.settings },
      nextTriggerAt: this.nextTriggerAt,
      notificationsSupported: this.notificationService.isSupported(),
      activePrompt: this.activePrompt,
      missedToday: this.missedToday
    }
  }

  public start(): ReminderStatus {
    this.startDriftCheckLoop()
    this.checkMissedWindowOnStartupOrResume()
    return this.recalculateSchedule()
  }

  private startDriftCheckLoop(): void {
    if (this.driftCheckId) {
      clearInterval(this.driftCheckId)
    }
    this.driftCheckId = setInterval(() => {
      const nowMs = Date.now()
      const currentTzOffset = new Date(nowMs).getTimezoneOffset()
      const tzChanged = currentTzOffset !== this.lastKnownTzOffsetMin
      const passedScheduled = this.nextTriggerAt != null && nowMs >= this.nextTriggerAt
      if (tzChanged || passedScheduled) {
        this.lastKnownTzOffsetMin = currentTzOffset
        if (passedScheduled) {
          this.handleReminderFired()
        } else {
          this.recalculateSchedule()
        }
      }
    }, DRIFT_CHECK_INTERVAL_MS)
  }

  private checkMissedWindowOnStartupOrResume(): void {
    const nowMs = Date.now()
    if (hasMissedReminderToday(this.settings, nowMs)) {
      this.settings.lastTriggeredDate = formatLocalDate(new Date(nowMs))
      this.saveSettings()
      this.activePrompt = true
      this.missedToday = true
    }
  }

  public recalculateSchedule(): ReminderStatus {
    this.clearTimer()

    const nowMs = Date.now()

    // Clear expired snooze timestamp if its window already elapsed while closed/asleep
    if (this.settings.snoozedUntil != null && this.settings.snoozedUntil <= nowMs) {
      this.settings.snoozedUntil = null
      this.saveSettings()
    }

    this.nextTriggerAt = calculateNextTriggerTimestamp(this.settings, nowMs)

    if (this.nextTriggerAt != null) {
      const delayMs = Math.max(250, this.nextTriggerAt - nowMs)
      if (delayMs > MAX_TIMEOUT_MS) {
        // Re-check cleanly before 32-bit timer overflow
        this.timeoutId = setTimeout(() => {
          this.recalculateSchedule()
        }, MAX_TIMEOUT_MS)
      } else {
        this.timeoutId = setTimeout(() => {
          this.handleReminderFired()
        }, delayMs)
      }
    }

    const status = this.getStatus()
    this.callbacks.onStatusChanged(status)
    return status
  }

  private handleReminderFired(): void {
    const now = new Date()
    const wasSnoozed = this.settings.snoozedUntil != null

    this.settings.snoozedUntil = null
    if (!wasSnoozed) {
      this.settings.lastTriggeredDate = formatLocalDate(now)
    }
    this.saveSettings()

    this.activePrompt = true
    this.notificationService.showDailyReminder({
      onClickOpen: () => {
        this.callbacks.onOpenRequested()
      },
      onSnooze: () => {
        this.snooze15Minutes()
      }
    })

    // Immediately compute and arm tomorrow's schedule (single active timer guarantee)
    this.recalculateSchedule()
  }

  public updateSettings(partial: { enabled?: boolean; time?: string }): ReminderStatus {
    const next = normalizeReminderSettings(
      {
        enabled: partial.enabled ?? this.settings.enabled,
        time: partial.time ?? this.settings.time,
        snoozedUntil: null,
        lastTriggeredDate:
          partial.time && partial.time !== this.settings.time
            ? null
            : this.settings.lastTriggeredDate
      },
      this.settings
    )
    this.settings = next
    if (!this.settings.enabled) {
      this.activePrompt = false
    }
    this.saveSettings()
    return this.recalculateSchedule()
  }

  public snooze15Minutes(): ReminderStatus {
    this.activePrompt = false
    this.notificationService.clearActive()
    this.settings.enabled = true
    this.settings.snoozedUntil = Date.now() + SNOOZE_DURATION_MS
    this.saveSettings()
    return this.recalculateSchedule()
  }

  public dismissActivePrompt(): ReminderStatus {
    this.activePrompt = false
    this.missedToday = false
    this.notificationService.clearActive()
    const status = this.getStatus()
    this.callbacks.onStatusChanged(status)
    return status
  }

  public sendTestNotification(): boolean {
    return this.notificationService.showDailyReminder(
      {
        onClickOpen: () => {
          this.callbacks.onOpenRequested()
        },
        onSnooze: () => {
          this.snooze15Minutes()
        }
      },
      true
    )
  }

  public handleSystemResume(): ReminderStatus {
    this.lastKnownTzOffsetMin = new Date().getTimezoneOffset()
    this.checkMissedWindowOnStartupOrResume()
    return this.recalculateSchedule()
  }

  private clearTimer(): void {
    if (this.timeoutId) {
      clearTimeout(this.timeoutId)
      this.timeoutId = null
    }
  }

  public dispose(): void {
    this.clearTimer()
    if (this.driftCheckId) {
      clearInterval(this.driftCheckId)
      this.driftCheckId = null
    }
    this.notificationService.clearActive()
  }
}

import React, { useState } from 'react'
import { ReminderStatus } from '../types/settings'

interface ReminderSettingsProps {
  reminderStatus: ReminderStatus | null
  bridgeAvailable: boolean
  onUpdateSettings: (payload: { enabled?: boolean; time?: string }) => Promise<void>
  onSnooze: () => Promise<void>
  onDismiss: () => Promise<void>
  onSendTest: () => Promise<boolean>
}

function formatNextTrigger(timestamp: number | null, enabled: boolean): string {
  if (!enabled) {
    return 'Reminders are disabled'
  }
  if (!timestamp) {
    return 'No reminder scheduled'
  }
  const date = new Date(timestamp)
  return date.toLocaleString([], {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  })
}

function ReminderSettings({
  reminderStatus,
  bridgeAvailable,
  onUpdateSettings,
  onSnooze,
  onDismiss,
  onSendTest
}: ReminderSettingsProps): React.JSX.Element {
  const [feedback, setFeedback] = useState<string>('')
  const [busy, setBusy] = useState<boolean>(false)

  const enabled = reminderStatus?.settings.enabled ?? true
  const time = reminderStatus?.settings.time ?? '13:00'
  const snoozedUntil = reminderStatus?.settings.snoozedUntil ?? null
  const nextTriggerAt = reminderStatus?.nextTriggerAt ?? null
  const notificationsSupported = reminderStatus?.notificationsSupported ?? false

  const handleToggleEnabled = async (): Promise<void> => {
    setBusy(true)
    setFeedback('')
    try {
      await onUpdateSettings({ enabled: !enabled })
      setFeedback(!enabled ? `Daily reminder enabled for ${time}.` : 'Daily reminders disabled.')
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : 'Unable to update reminder status.')
    } finally {
      setBusy(false)
    }
  }

  const handleTimeChange = async (nextTime: string): Promise<void> => {
    if (!nextTime) return
    setBusy(true)
    setFeedback('')
    try {
      await onUpdateSettings({ time: nextTime, enabled: true })
      setFeedback(`Daily reminder time updated to ${nextTime} local time.`)
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : 'Unable to update reminder time.')
    } finally {
      setBusy(false)
    }
  }

  const handleSnooze = async (): Promise<void> => {
    setBusy(true)
    setFeedback('')
    try {
      await onSnooze()
      setFeedback('Reminder snoozed for 15 minutes.')
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : 'Unable to snooze reminder.')
    } finally {
      setBusy(false)
    }
  }

  const handleTest = async (): Promise<void> => {
    setBusy(true)
    setFeedback('')
    try {
      const shown = await onSendTest()
      setFeedback(
        shown
          ? 'Test desktop notification sent. Click it to verify window focus.'
          : 'Desktop notifications are not supported on this system.'
      )
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : 'Unable to send test notification.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="module-layout">
      <article className="focus-card">
        <span className="eyebrow">DAILY WELLBEING REMINDER</span>
        <h3>Stay consistent without intrusion.</h3>
        <p>
          Receive a gentle daily desktop reminder at your preferred local time. Clicking a reminder
          opens FocusTellisense AI—your camera never starts automatically.
        </p>

        {!bridgeAvailable && (
          <p className="signal-error">
            Desktop reminder controls require the Electron application window.
          </p>
        )}

        <div className="reminder-form-row">
          <div className="reminder-control-group">
            <label htmlFor="reminder-enabled-toggle" className="reminder-label">
              Daily desktop notifications
            </label>
            <button
              id="reminder-enabled-toggle"
              type="button"
              className={enabled ? 'primary-button' : 'secondary-button'}
              disabled={!bridgeAvailable || busy}
              onClick={() => void handleToggleEnabled()}
            >
              {enabled ? 'Enabled' : 'Disabled'}
            </button>
          </div>

          <div className="reminder-control-group">
            <label htmlFor="reminder-time-input" className="reminder-label">
              Reminder time (local)
            </label>
            <input
              id="reminder-time-input"
              type="time"
              className="reminder-time-input"
              value={time}
              disabled={!bridgeAvailable || busy}
              onChange={(e) => void handleTimeChange(e.target.value)}
            />
          </div>
        </div>

        <div className="reminder-schedule-summary">
          <div className="reminder-summary-item">
            <span className="card-label">NEXT SCHEDULED REMINDER</span>
            <strong>{formatNextTrigger(nextTriggerAt, enabled)}</strong>
            {snoozedUntil != null && nextTriggerAt === snoozedUntil && (
              <span className="eyebrow" style={{ color: '#d97706', marginTop: '4px' }}>
                SNOOZED FOR 15 MINUTES
              </span>
            )}
          </div>
        </div>

        <div className="signal-actions">
          <button
            type="button"
            className="secondary-button"
            disabled={!bridgeAvailable || busy}
            onClick={() => void handleSnooze()}
          >
            Snooze 15 min
          </button>

          <button
            type="button"
            className="secondary-button"
            disabled={!bridgeAvailable || busy}
            onClick={() => void handleTest()}
          >
            Send test notification
          </button>

          {reminderStatus?.activePrompt && (
            <button
              type="button"
              className="secondary-button"
              disabled={!bridgeAvailable || busy}
              onClick={() => void onDismiss()}
            >
              Dismiss alert
            </button>
          )}
        </div>

        {feedback && <p className="notice">{feedback}</p>}
      </article>

      <article className="info-card">
        <span className="card-label">SCHEDULING &amp; PRIVACY BEHAVIOUR</span>
        <h3>Independent local scheduling.</h3>
        <p style={{ marginBottom: '12px' }}>
          Reminders run locally inside Electron and work even when the Health AI backend is offline.
          The next schedule is recalculated automatically when the app starts and when your computer
          wakes from sleep.
        </p>
        <p style={{ marginBottom: '14px' }}>
          <strong>Closed-app behaviour:</strong> Desktop notifications cannot be guaranteed after
          FocusTellisense AI is completely quit unless an operating-system login/background service
          is configured.
        </p>
        <span
          className="status-pill"
          style={
            notificationsSupported
              ? { backgroundColor: 'rgba(34, 197, 94, 0.15)', color: '#15803d' }
              : undefined
          }
        >
          {notificationsSupported
            ? '● OS Notifications Supported'
            : bridgeAvailable
              ? 'OS Notifications Unavailable'
              : 'Desktop App Required'}
        </span>
      </article>
    </section>
  )
}

export default ReminderSettings

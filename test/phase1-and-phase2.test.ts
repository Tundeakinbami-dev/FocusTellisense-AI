import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  buildSessionSummary,
  classifyMeasurementValidity,
  toIsoTimestamp
} from '../src/renderer/src/services/sessionManager.ts'
import {
  DEFAULT_REMINDER_TIME,
  calculateNextTriggerTimestamp,
  createDefaultReminderSettings,
  formatLocalDate,
  hasMissedReminderToday,
  normalizeReminderSettings,
  parseTimeString
} from '../src/main/services/reminderSchedule.ts'

describe('Phase 1: Session Measurement Validity & Isolation', () => {
  it('classifies measurement validity strictly by model-card confidence thresholds', () => {
    assert.equal(classifyMeasurementValidity(null, 'heart_rate'), 'unavailable')
    assert.equal(
      classifyMeasurementValidity({ value: 0, confidence: 90, stable: true }, 'heart_rate'),
      'unavailable'
    )
    assert.equal(
      classifyMeasurementValidity({ value: 72, confidence: 45, stable: true }, 'heart_rate'),
      'valid'
    )
    assert.equal(
      classifyMeasurementValidity({ value: 72, confidence: 25, stable: false }, 'heart_rate'),
      'calibrating'
    )
    assert.equal(
      classifyMeasurementValidity({ value: 14, confidence: 44, stable: false }, 'breathing_rate'),
      'calibrating'
    )
    assert.equal(
      classifyMeasurementValidity({ value: 42, confidence: 55, stable: true }, 'hrv_rmssd'),
      'valid'
    )
    assert.equal(
      classifyMeasurementValidity({ value: 42, confidence: 0, stable: false }, 'hrv_rmssd'),
      'insufficient'
    )
  })

  it('converts SmartSpectra microsecond timestamps to ISO strings', () => {
    const ms = Date.UTC(2026, 10, 25, 8, 30, 0)
    const us = ms * 1000
    assert.equal(toIsoTimestamp(us), new Date(ms).toISOString())
    assert.equal(toIsoTimestamp(ms), new Date(ms).toISOString())
  })

  it('never marks simulation or missing live metrics as valid live measurements', () => {
    const startMs = Date.UTC(2026, 10, 25, 9, 0, 0)
    const endMs = startMs + 45_000

    const emptyLiveSummary = buildSessionSummary({
      sessionId: 'live-empty',
      startedAtMs: startMs,
      endedAtMs: endMs,
      readings: { breathingRate: null, pulseRate: null, hrv: null },
      source: 'smartspectra_live'
    })
    assert.equal(emptyLiveSummary.has_valid_measurements, false)
    assert.equal(emptyLiveSummary.measurements.length, 3)
    assert.ok(emptyLiveSummary.measurements.every((m) => m.validity === 'unavailable'))

    const simSummary = buildSessionSummary({
      sessionId: 'sim-1',
      startedAtMs: startMs,
      endedAtMs: endMs,
      readings: {
        breathingRate: { value: 14.5, confidence: 96, stable: true },
        pulseRate: { value: 72.1, confidence: 95, stable: true },
        hrv: { value: 45.2, confidence: 92, stable: true }
      },
      source: 'development_simulation'
    })
    assert.equal(simSummary.has_valid_measurements, false)
    assert.equal(simSummary.source, 'development_simulation')
  })
})

describe('Phase 2: Daily Reminder Scheduling Logic', () => {
  it('defaults to 13:00 local time and validates HH:MM strings', () => {
    const defaults = createDefaultReminderSettings()
    assert.equal(defaults.enabled, true)
    assert.equal(defaults.time, DEFAULT_REMINDER_TIME)
    assert.equal(DEFAULT_REMINDER_TIME, '13:00')

    assert.deepEqual(parseTimeString('13:00'), { hours: 13, minutes: 0 })
    assert.throws(() => parseTimeString('25:00'))
    assert.throws(() => parseTimeString('invalid'))
  })

  it('schedules today before 13:00, tomorrow after 13:00, and prevents duplicates on restart', () => {
    const settings = createDefaultReminderSettings()

    const morning = new Date(2026, 10, 25, 10, 15, 0, 0)
    const morningTarget = calculateNextTriggerTimestamp(settings, morning.getTime())
    assert.equal(morningTarget, new Date(2026, 10, 25, 13, 0, 0, 0).getTime())

    const afternoon = new Date(2026, 10, 25, 14, 0, 0, 0)
    const afternoonTarget = calculateNextTriggerTimestamp(settings, afternoon.getTime())
    assert.equal(afternoonTarget, new Date(2026, 10, 26, 13, 0, 0, 0).getTime())

    // Restarted before 13:00 on same calendar date after already triggering today -> advances to tomorrow
    const alreadyTriggeredToday = normalizeReminderSettings({
      ...settings,
      lastTriggeredDate: formatLocalDate(morning)
    })
    const dedupTarget = calculateNextTriggerTimestamp(alreadyTriggeredToday, morning.getTime())
    assert.equal(dedupTarget, new Date(2026, 10, 26, 13, 0, 0, 0).getTime())
  })

  it('supports disable and 15-minute snooze override', () => {
    const nowMs = new Date(2026, 10, 25, 10, 0, 0, 0).getTime()

    const disabled = normalizeReminderSettings({ enabled: false })
    assert.equal(calculateNextTriggerTimestamp(disabled, nowMs), null)

    const snoozedUntil = nowMs + 15 * 60 * 1000
    const snoozed = normalizeReminderSettings({ enabled: true, snoozedUntil })
    assert.equal(calculateNextTriggerTimestamp(snoozed, nowMs), snoozedUntil)
  })

  it('detects missed daily reminder today once without duplicating if already triggered', () => {
    const afternoonMs = new Date(2026, 10, 25, 15, 30, 0, 0).getTime()
    const fresh = createDefaultReminderSettings()
    assert.equal(hasMissedReminderToday(fresh, afternoonMs), true)

    const alreadyHandled = normalizeReminderSettings({
      ...fresh,
      lastTriggeredDate: formatLocalDate(new Date(afternoonMs))
    })
    assert.equal(hasMissedReminderToday(alreadyHandled, afternoonMs), false)

    const morningMs = new Date(2026, 10, 25, 9, 0, 0, 0).getTime()
    assert.equal(hasMissedReminderToday(fresh, morningMs), false)
  })
})

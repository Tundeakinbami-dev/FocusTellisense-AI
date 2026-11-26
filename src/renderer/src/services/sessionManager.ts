import type { Reading, SignalReadings } from '../context/types'
import type {
  MeasurementSource,
  MeasurementType,
  MeasurementUnit,
  MeasurementValidity,
  PulseSignalAnalytics,
  SessionSummary,
  ValidatedMeasurement
} from '../types/session'

// Model-card confidence thresholds from @smartspectra/node-sdk generated.d.ts:
// breathing >= 45, pulse >= 40, HRV >= 50
export const CONFIDENCE_THRESHOLDS: Record<MeasurementType, number> = {
  breathing_rate: 45,
  heart_rate: 40,
  hrv_rmssd: 50
}

/**
 * Converts SmartSpectra microsecond timestamps (or JS ms timestamps) into ISO 8601 strings.
 */
export function toIsoTimestamp(
  rawTimestamp: number | null | undefined,
  fallbackMs?: number
): string {
  if (rawTimestamp != null && Number.isFinite(rawTimestamp) && rawTimestamp > 0) {
    // Microseconds since epoch are > 1e14; milliseconds are ~1.7e12
    const ms = rawTimestamp > 1e14 ? Math.floor(rawTimestamp / 1000) : rawTimestamp
    const date = new Date(ms)
    if (!Number.isNaN(date.getTime()) && date.getUTCFullYear() >= 2020) {
      return date.toISOString()
    }
  }
  return new Date(fallbackMs ?? Date.now()).toISOString()
}

/**
 * Classifies measurement validity strictly without promoting incomplete or low-confidence signals.
 */
export function classifyMeasurementValidity(
  reading: Pick<Reading, 'value' | 'confidence' | 'stable'> | null | undefined,
  measurementType: MeasurementType
): MeasurementValidity {
  if (!reading || reading.value == null || !Number.isFinite(reading.value) || reading.value <= 0) {
    return 'unavailable'
  }

  const minConfidence = CONFIDENCE_THRESHOLDS[measurementType]

  if (reading.stable === true) {
    if (reading.confidence == null || reading.confidence >= minConfidence) {
      return 'valid'
    }
  }

  if (reading.confidence != null && reading.confidence >= minConfidence) {
    return 'valid'
  }

  if (reading.confidence != null && reading.confidence > 0) {
    return 'calibrating'
  }

  return 'insufficient'
}

function buildValidatedMeasurement(
  sessionId: string,
  reading: Reading | null,
  measurementType: MeasurementType,
  unit: MeasurementUnit,
  source: MeasurementSource,
  fallbackMs: number
): ValidatedMeasurement {
  const validity = classifyMeasurementValidity(reading, measurementType)
  return {
    session_id: sessionId,
    captured_at: toIsoTimestamp(reading?.timestamp, fallbackMs),
    measurement_type: measurementType,
    value: validity === 'unavailable' ? null : (reading?.value ?? null),
    unit,
    signal_quality: reading?.confidence ?? null,
    stable: reading?.stable === true && validity === 'valid',
    validity,
    source,
    ...(measurementType === 'hrv_rmssd'
      ? {
          derivation_method:
            validity === 'unavailable'
              ? 'unavailable'
              : (reading?.derivationMethod ?? 'smartspectra_native'),
          window_seconds: reading?.windowSeconds ?? null
        }
      : {})
  }
}

/**
 * Builds a structured, validity-checked session summary strictly preserving source provenance.
 */
export function buildSessionSummary(params: {
  sessionId: string
  startedAtMs: number
  endedAtMs: number
  readings: SignalReadings
  source: MeasurementSource
  signalAnalytics?: PulseSignalAnalytics | null
}): SessionSummary {
  const { sessionId, startedAtMs, endedAtMs, readings, source, signalAnalytics } = params
  const durationSeconds = Math.max(0, Math.round((endedAtMs - startedAtMs) / 1000))

  const measurements: ValidatedMeasurement[] = [
    buildValidatedMeasurement(
      sessionId,
      readings.pulseRate,
      'heart_rate',
      'bpm',
      source,
      endedAtMs
    ),
    buildValidatedMeasurement(
      sessionId,
      readings.breathingRate,
      'breathing_rate',
      'br/min',
      source,
      endedAtMs
    ),
    buildValidatedMeasurement(sessionId, readings.hrv, 'hrv_rmssd', 'ms', source, endedAtMs)
  ]

  const validMeasurements = measurements.filter((m) => m.validity === 'valid')
  const qualityNotes: string[] = []

  if (source === 'development_simulation') {
    qualityNotes.push('Measurements originate from development simulation mode, not live sensors.')
  }

  for (const item of measurements) {
    if (item.validity === 'unavailable') {
      qualityNotes.push(`${item.measurement_type} was unavailable during this session.`)
    } else if (item.validity === 'calibrating') {
      qualityNotes.push(
        `${item.measurement_type} had low confidence (${item.signal_quality ?? 0}%) and did not stabilise.`
      )
    } else if (item.validity === 'insufficient') {
      qualityNotes.push(`${item.measurement_type} had insufficient signal quality.`)
    }
  }

  return {
    session_id: sessionId,
    started_at: new Date(startedAtMs).toISOString(),
    ended_at: new Date(endedAtMs).toISOString(),
    duration_seconds: durationSeconds,
    source,
    measurements,
    has_valid_measurements: validMeasurements.length > 0 && source === 'smartspectra_live',
    quality_notes: qualityNotes,
    signal_analytics: signalAnalytics ?? null
  }
}

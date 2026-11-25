export type MeasurementValidity = 'valid' | 'calibrating' | 'insufficient' | 'unavailable'

export type MeasurementSource = 'smartspectra_live' | 'development_simulation'

export type MeasurementType = 'heart_rate' | 'breathing_rate' | 'hrv_rmssd'

export type MeasurementUnit = 'bpm' | 'br/min' | 'ms'

export interface ValidatedMeasurement {
  session_id: string
  captured_at: string
  measurement_type: MeasurementType
  value: number | null
  unit: MeasurementUnit
  signal_quality: number | null
  stable: boolean
  validity: MeasurementValidity
  source: MeasurementSource
}

export interface SessionSummary {
  session_id: string
  started_at: string
  ended_at: string
  duration_seconds: number
  source: MeasurementSource
  measurements: ValidatedMeasurement[]
  has_valid_measurements: boolean
  quality_notes: string[]
}

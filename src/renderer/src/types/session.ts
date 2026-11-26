export type MeasurementValidity = 'valid' | 'calibrating' | 'insufficient' | 'unavailable'

export type MeasurementSource = 'smartspectra_live' | 'development_simulation'

export type MeasurementType = 'heart_rate' | 'breathing_rate' | 'hrv_rmssd'

export type MeasurementUnit = 'bpm' | 'br/min' | 'ms'

export type HrvDerivationMethod = 'smartspectra_native' | 'pulse_wave_ibi' | 'unavailable'

export type TrendDirection = 'rising' | 'steady' | 'easing' | 'insufficient' | 'unavailable'

export type AnalyticalStatus = 'ready' | 'calibrating' | 'unavailable'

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
  derivation_method?: HrvDerivationMethod | null
  window_seconds?: number | null
}

export interface PulseSignalAnalytics {
  pulse_signal_quality: number | null
  signal_stability: number | null
  measurement_consistency: number | null
  heart_rate_trend: TrendDirection
  hrv_trend: TrendDirection
  hrv_derivation_method: HrvDerivationMethod
  hrv_window_seconds: number | null
  hrv_valid_intervals: number | null
  sampling_rate_hz: number | null
  analytical_status: AnalyticalStatus
  notes: string[]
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
  signal_analytics?: PulseSignalAnalytics | null
}

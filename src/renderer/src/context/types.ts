import {
  HrvDerivationMethod,
  MeasurementSource,
  MeasurementValidity,
  PulseSignalAnalytics,
  SessionSummary
} from '../types/session'

export interface Reading {
  value: number | null
  confidence: number | null
  stable: boolean | null
  timestamp?: number | null
  validity?: MeasurementValidity
  source?: MeasurementSource
  derivationMethod?: HrvDerivationMethod
  windowSeconds?: number | null
  validIntervals?: number | null
  sdnn?: number | null
  meanNn?: number | null
  baevsky?: number | null
}

export interface SignalReadings {
  breathingRate: Reading | null
  pulseRate: Reading | null
  hrv: Reading | null
}

export interface SignalHistory {
  breathingRate: number[]
  pulseRate: number[]
  hrv: number[]
}

export interface HistoricalBaseline {
  heart_rate?: number
  breathing_rate?: number
  hrv_rmssd?: number
  session_count?: number
}

export interface MonitoringContextType {
  status: string
  isStarting: boolean
  isMonitoring: boolean
  isSimulating: boolean
  error: string
  validationHint: string | null
  validationCode: number | null
  readings: SignalReadings
  signalHistory: SignalHistory
  pulseWaveform: number[]
  pulseSignalAnalytics: PulseSignalAnalytics
  mediaStream: MediaStream | null
  cameraDevices: MediaDeviceInfo[]
  selectedCameraId: string
  setSelectedCameraId: (deviceId: string) => void
  startMonitoring: () => Promise<void>
  stopMonitoring: (keepReadings?: boolean) => Promise<void>
  toggleSimulation: () => void
  sessionElapsed: number
  sessionDuration: number
  isSessionComplete: boolean
  latestSessionSummary: SessionSummary | null
  resetSession: () => void
}

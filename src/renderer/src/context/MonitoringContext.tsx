import React, { useCallback, useEffect, useRef, useState } from 'react'
import { SmartSpectraSDK, breathingMetrics, cardioMetrics } from '@smartspectra/node-sdk/renderer'
import { decodeMetrics } from '@smartspectra/node-sdk/messages'
import { MonitoringContext } from './context'
import { Reading, SignalReadings, SignalHistory, MonitoringContextType } from './types'
import { MeasurementValidity, PulseSignalAnalytics, SessionSummary } from '../types/session'
import { buildSessionSummary, classifyMeasurementValidity } from '../services/sessionManager'
import {
  PulseWaveSample,
  analyzePulseSignalAndTrends,
  computePulseWaveHrvFromTrace,
  parseSdkTimestampMs
} from '../services/pulseAnalysis'

const emptyReadings: SignalReadings = {
  breathingRate: null,
  pulseRate: null,
  hrv: null
}

const initialHistory: SignalHistory = {
  breathingRate: [],
  pulseRate: [],
  hrv: []
}

const emptyPulseSignalAnalytics: PulseSignalAnalytics = {
  pulse_signal_quality: null,
  signal_stability: null,
  measurement_consistency: null,
  heart_rate_trend: 'unavailable',
  hrv_trend: 'unavailable',
  hrv_derivation_method: 'unavailable',
  hrv_window_seconds: null,
  hrv_valid_intervals: null,
  sampling_rate_hz: null,
  analytical_status: 'unavailable',
  notes: []
}

const FATAL_SDK_ERROR_CODES = new Set([2, 3, 4, 8, 13, 14])
const MAX_TRACE_SAMPLES = 2400 // ~80s at 30 Hz
const MIN_SESSION_DURATION = 45
const SESSION_DURATION = 75 // Allow up to 75s so 60s native HRV window + startup warmup can complete

const VALIDITY_RANK: Record<MeasurementValidity, number> = {
  valid: 3,
  calibrating: 2,
  insufficient: 1,
  unavailable: 0
}

function getLatestReading(
  values:
    | {
        value?: number | null
        confidence?: number | null
        stable?: boolean | null
        timestamp?: unknown
      }[]
    | null
    | undefined,
  measurementType: 'breathing_rate' | 'heart_rate'
): Reading | null {
  if (!values || values.length === 0) return null

  for (let i = values.length - 1; i >= 0; i--) {
    const sample = values[i]
    if (sample.value != null && Number.isFinite(sample.value) && sample.value > 0) {
      const candidate: Reading = {
        value: sample.value,
        confidence: sample.confidence ?? null,
        stable: sample.stable ?? null,
        timestamp: parseSdkTimestampMs(sample.timestamp),
        source: 'smartspectra_live'
      }
      candidate.validity = classifyMeasurementValidity(candidate, measurementType)
      return candidate
    }
  }
  return null
}

function getLatestHrvReading(
  values:
    | {
        rmssd?: number | null
        sdnn?: number | null
        meanNn?: number | null
        baevsky?: number | null
        confidence?: number | null
        stable?: boolean | null
        timestamp?: unknown
      }[]
    | null
    | undefined
): Reading | null {
  if (!values || values.length === 0) return null

  for (let i = values.length - 1; i >= 0; i--) {
    const sample = values[i]
    if (sample.rmssd != null && Number.isFinite(sample.rmssd) && sample.rmssd > 0) {
      const candidate: Reading = {
        value: sample.rmssd,
        confidence: sample.confidence ?? null,
        stable: sample.stable ?? null,
        timestamp: parseSdkTimestampMs(sample.timestamp),
        source: 'smartspectra_live',
        derivationMethod: 'smartspectra_native',
        windowSeconds: 60,
        sdnn: sample.sdnn ?? null,
        meanNn: sample.meanNn ?? null,
        baevsky: sample.baevsky ?? null
      }
      candidate.validity = classifyMeasurementValidity(candidate, 'hrv_rmssd')
      return candidate
    }
  }
  return null
}

function mergePulseTraceSamples(
  existing: PulseWaveSample[],
  incoming:
    | {
        value?: number | null
        confidence?: number | null
        stable?: boolean | null
        timestamp?: unknown
      }[]
    | null
    | undefined,
  isAccumulated: boolean
): PulseWaveSample[] {
  if (!incoming || incoming.length === 0) return existing

  const parsed: PulseWaveSample[] = []
  for (const sample of incoming) {
    const timestampMs = parseSdkTimestampMs(sample.timestamp)
    if (timestampMs != null && sample.value != null && Number.isFinite(sample.value)) {
      parsed.push({
        value: sample.value,
        confidence: sample.confidence ?? null,
        stable: sample.stable ?? null,
        timestampMs
      })
    }
  }
  if (parsed.length === 0) return existing

  const lastExistingTs = existing.length > 0 ? existing[existing.length - 1].timestampMs : -1
  if (!isAccumulated && parsed[0].timestampMs > lastExistingTs) {
    return [...existing, ...parsed].slice(-MAX_TRACE_SAMPLES)
  }

  const byTimestamp = new Map<number, PulseWaveSample>()
  for (const sample of existing) {
    byTimestamp.set(sample.timestampMs, sample)
  }
  for (const sample of parsed) {
    byTimestamp.set(sample.timestampMs, sample)
  }
  return Array.from(byTimestamp.values())
    .sort((a, b) => a.timestampMs - b.timestampMs)
    .slice(-MAX_TRACE_SAMPLES)
}

function pickPreferredHrvReading(
  current: Reading | null,
  incomingNative: Reading | null,
  derivedPulseWave: Reading | null
): { nextHrv: Reading | null; updatedFromNative: boolean; updatedFromPulseWave: boolean } {
  if (incomingNative?.validity === 'valid') {
    return { nextHrv: incomingNative, updatedFromNative: true, updatedFromPulseWave: false }
  }

  if (current?.derivationMethod === 'smartspectra_native' && current.validity === 'valid') {
    return { nextHrv: current, updatedFromNative: false, updatedFromPulseWave: false }
  }

  const candidates: Reading[] = []
  if (incomingNative && incomingNative.value != null && incomingNative.value > 0) {
    candidates.push(incomingNative)
  }
  if (derivedPulseWave && derivedPulseWave.value != null && derivedPulseWave.value > 0) {
    candidates.push(derivedPulseWave)
  }

  if (candidates.length === 0) {
    return { nextHrv: current, updatedFromNative: false, updatedFromPulseWave: false }
  }

  candidates.sort((a, b) => {
    const rankDiff =
      VALIDITY_RANK[b.validity ?? 'unavailable'] - VALIDITY_RANK[a.validity ?? 'unavailable']
    if (rankDiff !== 0) return rankDiff
    const aNative = a.derivationMethod === 'smartspectra_native' ? 1 : 0
    const bNative = b.derivationMethod === 'smartspectra_native' ? 1 : 0
    return bNative - aNative
  })

  const bestIncoming = candidates[0]
  const currentRank = VALIDITY_RANK[current?.validity ?? 'unavailable']
  const bestRank = VALIDITY_RANK[bestIncoming.validity ?? 'unavailable']

  if (current && currentRank > bestRank) {
    return { nextHrv: current, updatedFromNative: false, updatedFromPulseWave: false }
  }

  const fromNative = bestIncoming.derivationMethod === 'smartspectra_native'
  return {
    nextHrv: bestIncoming,
    updatedFromNative: fromNative,
    updatedFromPulseWave: !fromNative
  }
}

export function MonitoringProvider({ children }: { children: React.ReactNode }): React.JSX.Element {
  const sdkRef = useRef<SmartSpectraSDK | null>(null)
  const mediaStreamRef = useRef<MediaStream | null>(null)
  const readingsRef = useRef<SignalReadings>(emptyReadings)
  const signalHistoryRef = useRef<SignalHistory>(initialHistory)
  const pulseTraceBufferRef = useRef<PulseWaveSample[]>([])
  const pulseSignalAnalyticsRef = useRef<PulseSignalAnalytics>(emptyPulseSignalAnalytics)
  const validationHintRef = useRef<string | null>(null)
  const sessionIdRef = useRef<string>('')
  const sessionStartMsRef = useRef<number>(0)
  const isStoppingRef = useRef<boolean>(false)

  const [status, setStatus] = useState<string>('Not connected')
  const [isStarting, setIsStarting] = useState<boolean>(false)
  const [isMonitoring, setIsMonitoring] = useState<boolean>(false)
  const [isSimulating, setIsSimulating] = useState<boolean>(false)
  const [error, setError] = useState<string>('')
  const [readings, setReadings] = useState<SignalReadings>(emptyReadings)
  const [signalHistory, setSignalHistory] = useState<SignalHistory>(initialHistory)
  const [pulseWaveform, setPulseWaveform] = useState<number[]>([])
  const [pulseSignalAnalytics, setPulseSignalAnalytics] =
    useState<PulseSignalAnalytics>(emptyPulseSignalAnalytics)
  const [mediaStream, setMediaStream] = useState<MediaStream | null>(null)
  const [cameraDevices, setCameraDevices] = useState<MediaDeviceInfo[]>([])
  const [selectedCameraId, setSelectedCameraId] = useState<string>('')
  const [validationHint, setValidationHint] = useState<string | null>(null)
  const [validationCode, setValidationCode] = useState<number | null>(null)
  const [sessionElapsed, setSessionElapsed] = useState<number>(0)
  const [isSessionComplete, setIsSessionComplete] = useState<boolean>(false)
  const [latestSessionSummary, setLatestSessionSummary] = useState<SessionSummary | null>(null)

  useEffect(() => {
    readingsRef.current = readings
  }, [readings])

  // Enumerate available cameras
  useEffect(() => {
    if (navigator?.mediaDevices?.enumerateDevices) {
      navigator.mediaDevices
        .enumerateDevices()
        .then((devices) => {
          const videoInputs = devices.filter((device) => device.kind === 'videoinput')
          setCameraDevices(videoInputs)
          if (videoInputs.length > 0 && !selectedCameraId) {
            setSelectedCameraId(videoInputs[0].deviceId)
          }
        })
        .catch(() => {
          // Device enumeration permission error or unavailable
        })
    }
  }, [selectedCameraId])

  // Application teardown cleanup
  useEffect(() => {
    return () => {
      if (mediaStreamRef.current) {
        mediaStreamRef.current.getTracks().forEach((track) => track.stop())
        mediaStreamRef.current = null
      }
      setMediaStream(null)

      const sdk = sdkRef.current
      sdkRef.current = null
      if (sdk) {
        sdk.destroy()
      }
    }
  }, [])

  // Development simulation generator (strictly isolated from live SDK metrics)
  useEffect(() => {
    if (!isSimulating) return

    let phase = 0
    const generateReadings = (): void => {
      const now = Date.now()
      const breathingRate = Number((12 + Math.random() * 6).toFixed(1))
      const pulseRate = Number((65 + Math.random() * 20).toFixed(1))
      const hrv = Number((28 + Math.random() * 32).toFixed(1))

      const simReadings: SignalReadings = {
        breathingRate: {
          value: breathingRate,
          confidence: 96,
          stable: true,
          timestamp: now,
          validity: 'valid',
          source: 'development_simulation'
        },
        pulseRate: {
          value: pulseRate,
          confidence: 95,
          stable: true,
          timestamp: now,
          validity: 'valid',
          source: 'development_simulation'
        },
        hrv: {
          value: hrv,
          confidence: 92,
          stable: true,
          timestamp: now,
          validity: 'valid',
          source: 'development_simulation',
          derivationMethod: 'pulse_wave_ibi',
          windowSeconds: 30,
          validIntervals: 32
        }
      }

      const simHistory: SignalHistory = {
        breathingRate: [...signalHistoryRef.current.breathingRate, breathingRate].slice(-20),
        pulseRate: [...signalHistoryRef.current.pulseRate, pulseRate].slice(-20),
        hrv: [...signalHistoryRef.current.hrv, hrv].slice(-20)
      }
      signalHistoryRef.current = simHistory

      // Synthetic 30 Hz pulse waveform points solely for development preview
      const syntheticSamples: PulseWaveSample[] = Array.from({ length: 120 }, (_, idx) => {
        const t = phase + idx * 0.25
        return {
          value: Math.sin(t) * 0.7 + Math.sin(t * 2 + 0.6) * 0.25,
          confidence: 94,
          stable: true,
          timestampMs: now - (120 - idx) * 33.3
        }
      })
      phase += 1.2

      const { analytics, waveformPoints } = analyzePulseSignalAndTrends({
        source: 'development_simulation',
        pulseSamples: syntheticSamples,
        pulseHistory: simHistory.pulseRate,
        hrvHistory: simHistory.hrv,
        pulseReading: simReadings.pulseRate,
        breathingReading: simReadings.breathingRate,
        hrvReading: simReadings.hrv
      })
      pulseSignalAnalyticsRef.current = analytics

      setReadings(simReadings)
      setSignalHistory(simHistory)
      setPulseWaveform(waveformPoints)
      setPulseSignalAnalytics(analytics)
    }

    generateReadings()
    const intervalId = window.setInterval(generateReadings, 2000)

    return () => window.clearInterval(intervalId)
  }, [isSimulating])

  const clearLiveBuffers = useCallback((): void => {
    pulseTraceBufferRef.current = []
    signalHistoryRef.current = initialHistory
    pulseSignalAnalyticsRef.current = emptyPulseSignalAnalytics
    validationHintRef.current = null
    readingsRef.current = emptyReadings
    setReadings(emptyReadings)
    setSignalHistory(initialHistory)
    setPulseWaveform([])
    setPulseSignalAnalytics(emptyPulseSignalAnalytics)
    setValidationHint(null)
    setValidationCode(null)
  }, [])

  const stopMonitoring = useCallback(
    async (keepReadings = false, preserveError = false): Promise<void> => {
      if (isStoppingRef.current) {
        return
      }
      isStoppingRef.current = true
      const sdk = sdkRef.current

      if (!preserveError) {
        setError('')
      }

      try {
        if (sdk) {
          await sdk.stop()
          if (keepReadings) {
            // Allow final end-of-session accumulatedMetrics packets (including native HRV) to flush before destroy
            await new Promise((resolveFlush) => setTimeout(resolveFlush, 400))
          }
        }
      } catch {
        // Ignore stop errors if SDK already disconnected
      } finally {
        if (mediaStreamRef.current) {
          mediaStreamRef.current.getTracks().forEach((track) => track.stop())
          mediaStreamRef.current = null
        }
        setMediaStream(null)

        if (sdk) {
          sdk.destroy()
          sdkRef.current = null
        }

        setIsMonitoring(false)
        setValidationHint(null)
        setValidationCode(null)
        validationHintRef.current = null

        if (keepReadings) {
          const currentReadings = readingsRef.current
          const summary = buildSessionSummary({
            sessionId: sessionIdRef.current || `session-${Date.now()}`,
            startedAtMs: sessionStartMsRef.current || Date.now(),
            endedAtMs: Date.now(),
            readings: currentReadings,
            source: 'smartspectra_live',
            signalAnalytics: pulseSignalAnalyticsRef.current
          })
          setLatestSessionSummary(summary)
          setIsSessionComplete(true)
          setStatus(
            summary.has_valid_measurements
              ? 'Measurement complete · Results captured'
              : 'Session ended · No valid measurements received'
          )
        } else {
          setIsSessionComplete(false)
          setSessionElapsed(0)
          clearLiveBuffers()
          if (!preserveError) {
            setStatus('Not connected')
          }
        }

        isStoppingRef.current = false
      }
    },
    [clearLiveBuffers]
  )

  // Automated 45-75s measurement session timer: stops early at >=45s once valid HRV (native or pulse-wave IBI)
  // and live vitals stabilize, or waits up to 75s to accommodate SmartSpectra's 60s native HRV window.
  useEffect(() => {
    if (!isMonitoring) {
      return
    }

    const timer = window.setInterval(() => {
      setSessionElapsed((prev) => {
        const next = prev + 1
        const current = readingsRef.current
        const hasValidHrv =
          current.hrv?.validity === 'valid' && current.hrv.value != null && current.hrv.value > 0
        const hasNativeHrv = hasValidHrv && current.hrv?.derivationMethod === 'smartspectra_native'
        const allCoreVitalsValid =
          hasValidHrv &&
          current.pulseRate?.validity === 'valid' &&
          current.breathingRate?.validity === 'valid'

        if (
          (next >= MIN_SESSION_DURATION && (hasNativeHrv || allCoreVitalsValid)) ||
          next >= SESSION_DURATION
        ) {
          void stopMonitoring(true)
          return next
        }
        return next
      })
    }, 1000)

    return () => window.clearInterval(timer)
  }, [isMonitoring, stopMonitoring])

  const startMonitoring = async (): Promise<void> => {
    if (isStarting || isMonitoring || isStoppingRef.current) {
      return
    }

    if (isSimulating) {
      setIsSimulating(false)
    }

    sessionIdRef.current =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `session-${Date.now()}`
    sessionStartMsRef.current = Date.now()

    setError('')
    setIsSessionComplete(false)
    setLatestSessionSummary(null)
    setSessionElapsed(0)
    clearLiveBuffers()
    setIsStarting(true)
    setStatus('Acquiring camera & connecting...')

    try {
      if (
        typeof window === 'undefined' ||
        !window.api ||
        typeof window.api.getSmartSpectraApiKey !== 'function'
      ) {
        throw new Error(
          'SmartSpectra bridge unavailable: window.api is undefined. Please ensure you are running FocusTellisense AI inside the Electron desktop application window (npm run dev / npm start) and not in a regular web browser tab.'
        )
      }

      const apiKey = await window.api.getSmartSpectraApiKey()

      const sdk = new SmartSpectraSDK({
        apiKey,
        requestedMetrics: [...breathingMetrics, ...cardioMetrics],
        enableAccumulatedOutput: true,
        enableTelemetry: false
      })

      sdkRef.current = sdk

      sdk.on('processingStatus', (procStatus) => {
        console.info('[SmartSpectra] Processing status:', procStatus)
      })

      sdk.on('validationStatus', (code, timestampUs, hint) => {
        console.info('[SmartSpectra] Validation status:', { code, timestampUs, hint })
        setValidationCode(code)
        let resolvedHint: string | null = null
        if (code === 0) {
          resolvedHint = null
        } else if (code === 5) {
          resolvedHint = 'Lighting is too dark. Increase room lighting or use the brightness boost.'
        } else if (code === 11) {
          resolvedHint =
            'Camera frame rate is low (< 20 fps). Better lighting can improve frame rate.'
        } else if (code === 1) {
          resolvedHint = 'No face detected in frame. Please face the camera.'
        } else if (code === 2) {
          resolvedHint = 'Multiple faces detected. Single person monitoring only.'
        } else if (code === 3) {
          resolvedHint = 'Face is off-center. Please center your face in the preview.'
        } else if (code === 6) {
          resolvedHint = 'Lighting is too bright or glare detected on face.'
        } else if (code === 12) {
          resolvedHint = 'Excessive motion detected. Please remain steady.'
        } else if (hint) {
          resolvedHint = hint
        }
        validationHintRef.current = resolvedHint
        setValidationHint(resolvedHint)
      })

      sdk.on('frameSentThrough', (sent, timestampUs) => {
        console.info('[SmartSpectra] Frame sent through:', { sent, timestampUs })
      })

      sdk.on('streamAvailable', (stream) => {
        mediaStreamRef.current = stream
        setMediaStream(stream)
      })

      const handleMetricsPacket = (buffer: Uint8Array, isAccumulated = false): void => {
        try {
          const metrics = decodeMetrics(buffer)
          if (metrics.cardio?.hrv && metrics.cardio.hrv.length > 0) {
            console.info('[SmartSpectra] Native HRV samples:', {
              isAccumulated,
              samples: metrics.cardio.hrv.map((s) => ({
                rmssd: s.rmssd,
                sdnn: s.sdnn,
                confidence: s.confidence,
                stable: s.stable
              }))
            })
          }

          pulseTraceBufferRef.current = mergePulseTraceSamples(
            pulseTraceBufferRef.current,
            metrics.cardio?.arterialPressureTrace,
            isAccumulated
          )

          const latestBreathing = getLatestReading(metrics.breathing?.rate, 'breathing_rate')
          const latestPulse = getLatestReading(metrics.cardio?.pulseRate, 'heart_rate')
          const nativeHrvReading = getLatestHrvReading(metrics.cardio?.hrv)

          const effectivePulse = latestPulse ?? readingsRef.current.pulseRate
          const derivedPulseHrv =
            nativeHrvReading?.validity === 'valid'
              ? null
              : computePulseWaveHrvFromTrace({
                  samples: pulseTraceBufferRef.current,
                  latestPulseRateBpm: effectivePulse?.value ?? null,
                  latestPulseConfidence: effectivePulse?.confidence ?? null
                })

          const derivedHrvReading: Reading | null = derivedPulseHrv
            ? {
                value: derivedPulseHrv.rmssd,
                confidence: derivedPulseHrv.confidence,
                stable: derivedPulseHrv.stable,
                timestamp: derivedPulseHrv.timestampMs,
                validity: classifyMeasurementValidity(
                  {
                    value: derivedPulseHrv.rmssd,
                    confidence: derivedPulseHrv.confidence,
                    stable: derivedPulseHrv.stable
                  },
                  'hrv_rmssd'
                ),
                source: 'smartspectra_live',
                derivationMethod: 'pulse_wave_ibi',
                windowSeconds: derivedPulseHrv.windowSeconds,
                validIntervals: derivedPulseHrv.validIntervals,
                sdnn: derivedPulseHrv.sdnn,
                meanNn: derivedPulseHrv.meanNn
              }
            : null

          const pickBetter = (
            current: Reading | null,
            incoming: Reading | null
          ): Reading | null => {
            if (!incoming || incoming.value == null || incoming.value <= 0) {
              return current
            }
            if (current?.validity === 'valid' && incoming.validity !== 'valid') {
              return current
            }
            return incoming
          }

          const { nextHrv, updatedFromNative, updatedFromPulseWave } = pickPreferredHrvReading(
            readingsRef.current.hrv,
            nativeHrvReading,
            derivedHrvReading
          )

          const nextReadings: SignalReadings = {
            breathingRate: pickBetter(readingsRef.current.breathingRate, latestBreathing),
            pulseRate: pickBetter(readingsRef.current.pulseRate, latestPulse),
            hrv: nextHrv
          }
          readingsRef.current = nextReadings

          const nextHistory: SignalHistory = {
            breathingRate:
              latestBreathing?.value != null
                ? [...signalHistoryRef.current.breathingRate, latestBreathing.value].slice(-20)
                : signalHistoryRef.current.breathingRate,
            pulseRate:
              latestPulse?.value != null
                ? [...signalHistoryRef.current.pulseRate, latestPulse.value].slice(-20)
                : signalHistoryRef.current.pulseRate,
            hrv:
              (updatedFromNative || updatedFromPulseWave) && nextHrv?.value != null
                ? [...signalHistoryRef.current.hrv, nextHrv.value].slice(-20)
                : signalHistoryRef.current.hrv
          }
          signalHistoryRef.current = nextHistory

          const { analytics, waveformPoints } = analyzePulseSignalAndTrends({
            source: 'smartspectra_live',
            pulseSamples: pulseTraceBufferRef.current,
            pulseHistory: nextHistory.pulseRate,
            hrvHistory: nextHistory.hrv,
            pulseReading: nextReadings.pulseRate,
            breathingReading: nextReadings.breathingRate,
            hrvReading: nextReadings.hrv,
            validationHint: validationHintRef.current
          })
          pulseSignalAnalyticsRef.current = analytics

          if (isAccumulated) {
            console.info('[SmartSpectra] Accumulated end-of-session metrics received:', {
              hasPulse: Boolean(nextReadings.pulseRate),
              hasBreathing: Boolean(nextReadings.breathingRate),
              hasHrv: Boolean(nextReadings.hrv),
              hrvMethod: nextReadings.hrv?.derivationMethod ?? 'unavailable'
            })
          }

          setReadings(nextReadings)
          setSignalHistory(nextHistory)
          setPulseWaveform(waveformPoints)
          setPulseSignalAnalytics(analytics)
        } catch (caughtError) {
          console.error('[SmartSpectra] Metrics decoding failed:', caughtError)
          setError('A signal update could not be interpreted. Monitoring can continue.')
        }
      }

      sdk.on('metrics', (buffer) => handleMetricsPacket(buffer, false))
      sdk.on('accumulatedMetrics', (buffer) => handleMetricsPacket(buffer, true))

      sdk.on('error', (code, message) => {
        const displayMessage = message || 'SmartSpectra reported an error.'
        setError(displayMessage)
        setStatus('Connection error')
        if (FATAL_SDK_ERROR_CODES.has(code)) {
          void stopMonitoring(false, true)
        }
      })

      // If user selected a specific camera device, attach it
      if (selectedCameraId && navigator?.mediaDevices?.getUserMedia) {
        try {
          const customStream = await navigator.mediaDevices.getUserMedia({
            video: {
              deviceId: { exact: selectedCameraId },
              width: { ideal: 1280 },
              height: { ideal: 720 },
              frameRate: { ideal: 30 }
            }
          })

          sdk.useMediaStream(customStream)
          mediaStreamRef.current = customStream
          setMediaStream(customStream)
        } catch {
          // If specific device request fails, proceed with default acquire
        }
      }

      await sdk.start()

      setIsMonitoring(true)
      setStatus('Monitoring')
    } catch (caughtError) {
      const message =
        caughtError instanceof Error
          ? caughtError.message
          : 'Unable to start SmartSpectra monitoring.'

      setError(message)
      setStatus('Not connected')

      if (mediaStreamRef.current) {
        mediaStreamRef.current.getTracks().forEach((track) => track.stop())
        mediaStreamRef.current = null
      }
      setMediaStream(null)

      const sdk = sdkRef.current
      sdkRef.current = null
      if (sdk) {
        sdk.destroy()
      }
    } finally {
      setIsStarting(false)
    }
  }

  const resetSession = (): void => {
    setIsSessionComplete(false)
    setLatestSessionSummary(null)
    setSessionElapsed(0)
    setError('')
    clearLiveBuffers()
    setStatus('Ready to monitor')
  }

  const toggleSimulation = (): void => {
    setIsSessionComplete(false)
    setLatestSessionSummary(null)
    setSessionElapsed(0)
    if (isSimulating) {
      setIsSimulating(false)
      clearLiveBuffers()
      setStatus('Simulation stopped')
    } else {
      if (isMonitoring) {
        void stopMonitoring(false)
      }
      clearLiveBuffers()
      setError('')
      setIsSimulating(true)
      setStatus('Simulation active')
    }
  }

  const value: MonitoringContextType = {
    status,
    isStarting,
    isMonitoring,
    isSimulating,
    error,
    validationHint,
    validationCode,
    readings,
    signalHistory,
    pulseWaveform,
    pulseSignalAnalytics,
    mediaStream,
    cameraDevices,
    selectedCameraId,
    setSelectedCameraId,
    startMonitoring,
    stopMonitoring,
    toggleSimulation,
    sessionElapsed,
    sessionDuration: SESSION_DURATION,
    isSessionComplete,
    latestSessionSummary,
    resetSession
  }

  return <MonitoringContext.Provider value={value}>{children}</MonitoringContext.Provider>
}

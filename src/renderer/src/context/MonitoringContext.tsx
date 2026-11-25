import React, { useCallback, useEffect, useRef, useState } from 'react'
import { SmartSpectraSDK, breathingMetrics, cardioMetrics } from '@smartspectra/node-sdk/renderer'
import { decodeMetrics } from '@smartspectra/node-sdk/messages'
import { MonitoringContext } from './context'
import { Reading, SignalReadings, SignalHistory, MonitoringContextType } from './types'
import { SessionSummary } from '../types/session'
import { buildSessionSummary, classifyMeasurementValidity } from '../services/sessionManager'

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

const FATAL_SDK_ERROR_CODES = new Set([2, 3, 4, 8, 13, 14])

function parseSdkTimestamp(rawTimestamp: unknown): number | null {
  if (rawTimestamp == null) return null
  const num = Number(rawTimestamp)
  return Number.isFinite(num) && num > 0 ? num : null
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
        timestamp: parseSdkTimestamp(sample.timestamp),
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
        timestamp: parseSdkTimestamp(sample.timestamp),
        source: 'smartspectra_live'
      }
      candidate.validity = classifyMeasurementValidity(candidate, 'hrv_rmssd')
      return candidate
    }
  }
  return null
}

export function MonitoringProvider({ children }: { children: React.ReactNode }): React.JSX.Element {
  const sdkRef = useRef<SmartSpectraSDK | null>(null)
  const mediaStreamRef = useRef<MediaStream | null>(null)
  const readingsRef = useRef<SignalReadings>(emptyReadings)
  const sessionIdRef = useRef<string>('')
  const sessionStartMsRef = useRef<number>(0)

  const [status, setStatus] = useState<string>('Not connected')
  const [isStarting, setIsStarting] = useState<boolean>(false)
  const [isMonitoring, setIsMonitoring] = useState<boolean>(false)
  const [isSimulating, setIsSimulating] = useState<boolean>(false)
  const [error, setError] = useState<string>('')
  const [readings, setReadings] = useState<SignalReadings>(emptyReadings)
  const [signalHistory, setSignalHistory] = useState<SignalHistory>(initialHistory)
  const [mediaStream, setMediaStream] = useState<MediaStream | null>(null)
  const [cameraDevices, setCameraDevices] = useState<MediaDeviceInfo[]>([])
  const [selectedCameraId, setSelectedCameraId] = useState<string>('')
  const [validationHint, setValidationHint] = useState<string | null>(null)
  const [sessionElapsed, setSessionElapsed] = useState<number>(0)
  const [isSessionComplete, setIsSessionComplete] = useState<boolean>(false)
  const [latestSessionSummary, setLatestSessionSummary] = useState<SessionSummary | null>(null)
  const MIN_SESSION_DURATION = 45
  const SESSION_DURATION = 60 // 45-60s measurement window so HRV NN-intervals can stabilize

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

    const generateReadings = (): void => {
      const now = Date.now()
      const breathingRate = Number((12 + Math.random() * 6).toFixed(1))
      const pulseRate = Number((65 + Math.random() * 20).toFixed(1))
      const hrv = Number((25 + Math.random() * 35).toFixed(1))

      setReadings({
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
          source: 'development_simulation'
        }
      })

      setSignalHistory((previous) => ({
        breathingRate: [...previous.breathingRate, breathingRate].slice(-20),
        pulseRate: [...previous.pulseRate, pulseRate].slice(-20),
        hrv: [...previous.hrv, hrv].slice(-20)
      }))
    }

    generateReadings()
    const intervalId = window.setInterval(generateReadings, 2000)

    return () => window.clearInterval(intervalId)
  }, [isSimulating])

  const stopMonitoring = useCallback(
    async (keepReadings = false, preserveError = false): Promise<void> => {
      const sdk = sdkRef.current

      if (!preserveError) {
        setError('')
      }

      try {
        if (sdk) {
          await sdk.stop()
          if (keepReadings) {
            // Allow any final end-of-session accumulatedMetrics MessagePort event (e.g. HRV) to arrive before destroy
            await new Promise((resolveFlush) => setTimeout(resolveFlush, 100))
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

        if (keepReadings) {
          const currentReadings = readingsRef.current
          const summary = buildSessionSummary({
            sessionId: sessionIdRef.current || `session-${Date.now()}`,
            startedAtMs: sessionStartMsRef.current || Date.now(),
            endedAtMs: Date.now(),
            readings: currentReadings,
            source: 'smartspectra_live'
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
          readingsRef.current = emptyReadings
          setReadings(emptyReadings)
          if (!preserveError) {
            setStatus('Not connected')
          }
        }
      }
    },
    []
  )

  // Automated 45-60s measurement session epoch timer (completes at 45s once HRV locks, or up to 60s max)
  useEffect(() => {
    if (!isMonitoring) {
      return
    }

    const timer = window.setInterval(() => {
      setSessionElapsed((prev) => {
        const next = prev + 1
        const hasHrv = readingsRef.current.hrv?.value != null && readingsRef.current.hrv.value > 0
        if ((next >= MIN_SESSION_DURATION && hasHrv) || next >= SESSION_DURATION) {
          void stopMonitoring(true)
          return next
        }
        return next
      })
    }, 1000)

    return () => window.clearInterval(timer)
  }, [isMonitoring, stopMonitoring])

  const startMonitoring = async (): Promise<void> => {
    if (isStarting || isMonitoring) {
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
    setValidationHint(null)
    setIsSessionComplete(false)
    setLatestSessionSummary(null)
    setSessionElapsed(0)
    readingsRef.current = emptyReadings
    setReadings(emptyReadings)
    setSignalHistory(initialHistory)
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
        if (code === 0) {
          setValidationHint(null)
        } else if (code === 5) {
          setValidationHint(
            'Lighting is too dark. Increase room lighting or use the brightness boost.'
          )
        } else if (code === 11) {
          setValidationHint(
            'Camera frame rate is low (< 20 fps). Better lighting can improve frame rate.'
          )
        } else if (code === 1) {
          setValidationHint('No face detected in frame. Please face the camera.')
        } else if (code === 2) {
          setValidationHint('Multiple faces detected. Single person monitoring only.')
        } else if (code === 3) {
          setValidationHint('Face is off-center. Please center your face in the preview.')
        } else if (code === 6) {
          setValidationHint('Lighting is too bright or glare detected on face.')
        } else if (code === 12) {
          setValidationHint('Excessive motion detected. Please remain steady.')
        } else if (hint) {
          setValidationHint(hint)
        }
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
            console.info('[SmartSpectra] HRV samples:', {
              isAccumulated,
              samples: metrics.cardio.hrv.map((s) => ({
                rmssd: s.rmssd,
                sdnn: s.sdnn,
                confidence: s.confidence,
                stable: s.stable
              }))
            })
          }
          const latestBreathing = getLatestReading(metrics.breathing?.rate, 'breathing_rate')
          const latestPulse = getLatestReading(metrics.cardio?.pulseRate, 'heart_rate')
          const latestHrvReading = getLatestHrvReading(metrics.cardio?.hrv)

          if (isAccumulated) {
            console.info('[SmartSpectra] Accumulated end-of-session metrics received:', {
              hasPulse: Boolean(latestPulse),
              hasBreathing: Boolean(latestBreathing),
              hasHrv: Boolean(latestHrvReading)
            })
          }

          setReadings((prev) => {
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

            const next: SignalReadings = {
              breathingRate: pickBetter(prev.breathingRate, latestBreathing),
              pulseRate: pickBetter(prev.pulseRate, latestPulse),
              hrv: pickBetter(prev.hrv, latestHrvReading)
            }
            readingsRef.current = next
            return next
          })

          setSignalHistory((prev) => ({
            breathingRate:
              latestBreathing?.value != null
                ? [...prev.breathingRate, latestBreathing.value].slice(-20)
                : prev.breathingRate,
            pulseRate:
              latestPulse?.value != null
                ? [...prev.pulseRate, latestPulse.value].slice(-20)
                : prev.pulseRate,
            hrv:
              latestHrvReading?.value != null
                ? [...prev.hrv, latestHrvReading.value].slice(-20)
                : prev.hrv
          }))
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
    setValidationHint(null)
    readingsRef.current = emptyReadings
    setReadings(emptyReadings)
    setSignalHistory(initialHistory)
    setStatus('Ready to monitor')
  }

  const toggleSimulation = (): void => {
    setValidationHint(null)
    setIsSessionComplete(false)
    setLatestSessionSummary(null)
    setSessionElapsed(0)
    if (isSimulating) {
      setIsSimulating(false)
      setStatus('Simulation stopped')
      setReadings(emptyReadings)
    } else {
      if (isMonitoring) {
        void stopMonitoring(false)
      }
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
    readings,
    signalHistory,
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

import React, { useEffect, useRef, useState } from 'react'
import { Reading, HistoricalBaseline } from '../context/types'
import { useMonitoring } from '../context/useMonitoring'
import { HrvDerivationMethod, TrendDirection } from '../types/session'

interface SignalMonitorProps {
  historicalBaseline?: HistoricalBaseline | null
}

function formatReadingTimestamp(timestamp: number | null | undefined): string {
  if (timestamp == null || !Number.isFinite(timestamp) || timestamp <= 0) {
    return 'Awaiting timestamp'
  }
  const ms = timestamp > 1e14 ? Math.floor(timestamp / 1000) : timestamp
  const date = new Date(ms)
  if (Number.isNaN(date.getTime()) || date.getUTCFullYear() < 2020) {
    return 'Awaiting timestamp'
  }
  return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
}

function formatHrvMethod(method: HrvDerivationMethod | undefined): string {
  if (method === 'smartspectra_native') return 'SmartSpectra Native HRV'
  if (method === 'pulse_wave_ibi') return 'Pulse-Wave IBI (RMSSD)'
  return 'Unavailable'
}

function formatTrendLabel(trend: TrendDirection): string {
  switch (trend) {
    case 'rising':
      return 'Rising'
    case 'steady':
      return 'Steady'
    case 'easing':
      return 'Easing'
    case 'insufficient':
      return 'Building history'
    default:
      return 'Unavailable'
  }
}

function SignalMonitor({ historicalBaseline = null }: SignalMonitorProps): React.JSX.Element {
  const {
    status,
    isStarting,
    isMonitoring,
    isSimulating,
    error,
    validationHint,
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
    sessionDuration,
    isSessionComplete,
    latestSessionSummary,
    resetSession
  } = useMonitoring()

  const [brightness, setBrightness] = useState<number>(135)
  const [showHrvInfo, setShowHrvInfo] = useState<boolean>(false)
  const videoRef = useRef<HTMLVideoElement | null>(null)
  const validLiveCount = [readings.breathingRate, readings.pulseRate, readings.hrv].filter(
    (item) => item?.source === 'smartspectra_live' && item?.validity === 'valid'
  ).length

  // Attach active media stream to local preview video element
  useEffect(() => {
    const video = videoRef.current
    if (video && mediaStream) {
      video.srcObject = mediaStream
      void video.play().catch(() => {})
    } else if (video) {
      video.srcObject = null
    }

    return () => {
      if (video) {
        video.srcObject = null
      }
    }
  }, [mediaStream])

  const renderTrendChart = (
    label: string,
    history: number[],
    type: 'breathing' | 'pulse' | 'hrv' | 'waveform'
  ): React.JSX.Element => {
    if (history.length < (type === 'waveform' ? 6 : 1)) {
      return (
        <div className="signal-dynamic-chart-wrapper is-waiting">
          <svg
            viewBox="0 0 300 65"
            className="signal-dynamic-chart"
            role="img"
            aria-label={`${label} waiting for data`}
          >
            <line
              x1="0"
              y1="32.5"
              x2="300"
              y2="32.5"
              stroke="rgba(78, 232, 197, 0.3)"
              strokeWidth="2"
              strokeDasharray="6 4"
            />
          </svg>
        </div>
      )
    }

    const min = Math.min(...history)
    const max = Math.max(...history)
    const minRange = type === 'pulse' ? 10 : type === 'breathing' ? 4 : type === 'hrv' ? 15 : 0.05
    const range = Math.max(max - min, minRange)
    const midpoint = (max + min) / 2
    const baselineMin = midpoint - range / 2

    const points = history
      .map((value, index) => {
        const x = history.length === 1 ? 150 : (index / (history.length - 1)) * 300
        const y = 55 - ((value - baselineMin) / range) * 45
        return `${x.toFixed(1)},${y.toFixed(1)}`
      })
      .join(' ')

    return (
      <div className="signal-dynamic-chart-wrapper">
        <svg
          viewBox="0 0 300 65"
          className="signal-dynamic-chart"
          role="img"
          aria-label={`${label} real-time trend`}
        >
          <polyline
            points={points}
            fill="none"
            stroke="#4ee8c5"
            strokeWidth={type === 'waveform' ? '2.2' : '2.8'}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </div>
    )
  }

  const renderMetricCategory = ({
    categoryLabel,
    metricLabel,
    reading,
    unit,
    history,
    type,
    unavailableMessage
  }: {
    categoryLabel: string
    metricLabel: string
    reading: Reading | null
    unit: string
    history: number[]
    type: 'breathing' | 'pulse' | 'hrv'
    unavailableMessage: string
  }): React.JSX.Element => {
    const isActive = reading?.value !== null && reading?.value !== undefined && reading.value > 0
    const isSimulated = reading?.source === 'development_simulation' || isSimulating

    return (
      <article className={`signal-reading reading-${type} ${isActive ? 'is-active' : ''}`}>
        <div className="signal-category-header">
          <span className="signal-category-eyebrow">{categoryLabel}</span>
          {isActive && (
            <span className={`signal-source-badge ${isSimulated ? 'is-simulated' : ''}`}>
              {isSimulated
                ? 'Simulated'
                : type === 'hrv'
                  ? formatHrvMethod(reading?.derivationMethod)
                  : 'Camera rPPG'}
            </span>
          )}
        </div>

        <div className="signal-reading-header">
          <span className="card-label">{metricLabel}</span>
          {isActive && (
            <span
              className={`status-pill ${reading?.validity === 'valid' || reading?.stable ? 'pill-stable' : 'pill-calibrating'}`}
              style={{
                fontSize: '11px',
                padding: '2px 8px',
                backgroundColor:
                  reading?.validity === 'valid' || reading?.stable
                    ? 'rgba(34, 197, 94, 0.2)'
                    : 'rgba(234, 179, 8, 0.2)',
                color: reading?.validity === 'valid' || reading?.stable ? '#86efac' : '#fde047',
                borderRadius: '12px'
              }}
            >
              {isSessionComplete
                ? reading?.validity === 'valid' || reading?.stable
                  ? '● Captured'
                  : '○ Unverified'
                : reading?.validity === 'valid' || reading?.stable
                  ? '● Stable'
                  : '○ Calibrating'}
            </span>
          )}
        </div>

        {renderTrendChart(metricLabel, history, type)}

        <div className="signal-reading-value">
          {isActive ? (
            <>
              {reading?.value?.toFixed(1)} <span>{unit}</span>
            </>
          ) : isSessionComplete ? (
            'Unavailable'
          ) : (
            'Waiting for data'
          )}
        </div>

        {isActive ? (
          <div className="signal-telemetry-meta">
            <span>Captured: {formatReadingTimestamp(reading?.timestamp)}</span>
            {reading?.confidence != null && (
              <span>Quality: {Math.round(reading.confidence)}% confidence</span>
            )}
            {type === 'hrv' && reading?.windowSeconds != null && (
              <span>
                Window: {reading.windowSeconds}s
                {reading.validIntervals != null ? ` · ${reading.validIntervals} NN intervals` : ''}
              </span>
            )}
          </div>
        ) : (
          <p className="signal-reading-waiting">
            {isSessionComplete
              ? unavailableMessage
              : type === 'hrv'
                ? 'Capturing pulse waveform... RMSSD needs >= 15s of clean beat-to-beat intervals (never estimated from average BPM).'
                : 'A camera-derived reading will appear when the SmartSpectra signal stabilizes.'}
          </p>
        )}

        {type === 'hrv' && (
          <div className="signal-hrv-explainer-wrap">
            <button
              type="button"
              className="signal-hrv-toggle"
              onClick={() => setShowHrvInfo((prev) => !prev)}
            >
              {showHrvInfo ? 'Hide HRV explanation' : 'What does HRV (RMSSD) measure?'}
            </button>
            {showHrvInfo && (
              <p className="signal-hrv-explainer">
                RMSSD measures millisecond variation between consecutive heartbeats detected from
                facial pulse waves. It reflects autonomic rhythm changes across rest, posture, and
                breathing, and requires clean optical framing without motion. It is not a medical
                diagnosis or standalone indicator of stress or illness.
              </p>
            )}
          </div>
        )}
      </article>
    )
  }

  const isAnalyticsActive =
    pulseSignalAnalytics.analytical_status !== 'unavailable' || pulseWaveform.length >= 6
  const isAnalyticsSimulated =
    isSimulating || readings.pulseRate?.source === 'development_simulation'

  // Optional cross-session context ONLY when Measurement History consent is enabled
  const crossSessionNotes: string[] = []
  if (historicalBaseline && (historicalBaseline.session_count ?? 0) >= 1 && !isAnalyticsSimulated) {
    if (historicalBaseline.heart_rate != null && readings.pulseRate?.value != null) {
      const hrDelta = Number((readings.pulseRate.value - historicalBaseline.heart_rate).toFixed(1))
      const sign = hrDelta >= 0 ? '+' : ''
      crossSessionNotes.push(
        `Heart rate is ${sign}${hrDelta} bpm vs ${historicalBaseline.session_count}-session saved average (${historicalBaseline.heart_rate} bpm).`
      )
    }
    if (historicalBaseline.hrv_rmssd != null && readings.hrv?.value != null) {
      const hrvDelta = Number((readings.hrv.value - historicalBaseline.hrv_rmssd).toFixed(1))
      const sign = hrvDelta >= 0 ? '+' : ''
      crossSessionNotes.push(
        `HRV (RMSSD) is ${sign}${hrvDelta} ms vs your saved baseline (${historicalBaseline.hrv_rmssd} ms).`
      )
    }
  }

  const displayedAnalyticsNotes = [...crossSessionNotes, ...pulseSignalAnalytics.notes].slice(0, 3)

  return (
    <section className="signal-monitor-layout">
      <article className="info-card signal-card">
        <span className="eyebrow">PRESAGE SMARTSPECTRA · CAMERA-ONLY</span>

        <div className="large-status">
          <span className={`status-dot ${isMonitoring || isSimulating ? 'online' : 'offline'}`} />
          {status}
        </div>
        {(isSimulating || status === 'Simulation stopped') && (
          <span className="eyebrow" style={{ color: '#d97706' }}>
            DEVELOPMENT SIMULATION · NOT LIVE DATA
          </span>
        )}

        <h3>Four-category physiological monitoring</h3>

        <p>
          Camera-only acquisition across cardiovascular, respiratory, HRV, and pulse-signal quality
          analysis. No external sensors or wearables are required.
        </p>

        {cameraDevices.length > 1 && (
          <div style={{ marginBottom: '16px' }}>
            <label
              htmlFor="camera-select"
              style={{ fontSize: '13px', color: '#475569', display: 'block', marginBottom: '6px' }}
            >
              Select Camera:
            </label>
            <select
              id="camera-select"
              value={selectedCameraId}
              onChange={(e) => setSelectedCameraId(e.target.value)}
              disabled={isMonitoring || isStarting}
              style={{
                padding: '6px 12px',
                borderRadius: '6px',
                border: '1px solid #cbd5e1',
                backgroundColor: '#ffffff',
                fontSize: '13px'
              }}
            >
              {cameraDevices.map((dev) => (
                <option key={dev.deviceId} value={dev.deviceId}>
                  {dev.label || `Camera ${dev.deviceId.slice(0, 8)}`}
                </option>
              ))}
            </select>
          </div>
        )}

        {isMonitoring && (
          <div className="signal-session-progress">
            <div className="session-progress-header">
              <span>
                Capturing vitals:{' '}
                <strong>
                  {sessionElapsed}s / {sessionDuration}s
                </strong>
              </span>
              <span>
                {validLiveCount > 0
                  ? `${validLiveCount}/3 valid physiological signals ready`
                  : 'Calibrating (0/3 ready)'}{' '}
                · {Math.round((sessionElapsed / sessionDuration) * 100)}%
              </span>
            </div>
            <div className="session-progress-track">
              <div
                className="session-progress-fill"
                style={{ width: `${Math.min(100, (sessionElapsed / sessionDuration) * 100)}%` }}
              />
            </div>
          </div>
        )}

        {isSessionComplete && latestSessionSummary && (
          <div
            className={
              latestSessionSummary.has_valid_measurements
                ? 'signal-session-complete-banner'
                : 'signal-validation-alert'
            }
            role="status"
          >
            {latestSessionSummary.has_valid_measurements ? (
              <>
                <span className="complete-badge">✓ Captured</span>
                <span>
                  Physiological readings finalized ({latestSessionSummary.duration_seconds}s).
                  Camera stopped cleanly.
                </span>
              </>
            ) : (
              <>
                <span className="validation-alert-dot">●</span>
                <span>
                  Session ended after {latestSessionSummary.duration_seconds}s without valid live
                  SDK measurements. Missing readings are marked unavailable, never invented.
                </span>
              </>
            )}
          </div>
        )}

        <div className="signal-actions">
          {isSessionComplete ? (
            <>
              <button
                className="primary-button"
                onClick={() => void startMonitoring()}
                disabled={isStarting}
              >
                Start new monitoring session
              </button>
              <button className="secondary-button" onClick={resetSession}>
                Clear results
              </button>
              <button className="secondary-button" onClick={toggleSimulation}>
                Start simulation
              </button>
            </>
          ) : isMonitoring ? (
            <>
              <button className="primary-button" onClick={() => void stopMonitoring(true)}>
                Capture &amp; finish early
              </button>
              <button className="secondary-button" onClick={() => void stopMonitoring(false)}>
                Cancel
              </button>
            </>
          ) : (
            <>
              <button
                className="primary-button"
                onClick={() => void startMonitoring()}
                disabled={isStarting || isMonitoring || isSimulating}
              >
                {isStarting ? 'Connecting...' : 'Start live monitoring'}
              </button>

              <button
                className="secondary-button"
                onClick={() => void stopMonitoring(false)}
                disabled={!isMonitoring && !isStarting}
              >
                Stop live monitoring
              </button>

              <button
                className="secondary-button"
                onClick={toggleSimulation}
                disabled={isMonitoring || isStarting}
              >
                {isSimulating ? 'Stop simulation' : 'Start simulation'}
              </button>
            </>
          )}
        </div>

        {error && <p className="signal-error">{error}</p>}
      </article>

      <article className="info-card signal-preview-card">
        <span className="card-label">CAMERA PREVIEW</span>

        <video
          ref={videoRef}
          className="signal-video"
          autoPlay
          muted
          playsInline
          style={{
            filter: `brightness(${brightness}%) contrast(1.06)`,
            transform: 'scaleX(-1)'
          }}
        />

        {validationHint && (
          <div className="signal-validation-alert" role="status">
            <span className="validation-alert-dot">●</span>
            {validationHint}
          </div>
        )}

        <div className="camera-preview-footer">
          <p className="signal-reading-waiting">
            {mediaStream
              ? 'Camera active · Live monitoring in progress'
              : isSessionComplete
                ? 'Camera stopped · Resources released'
                : 'The preview is active only during a monitoring session.'}
          </p>

          {mediaStream && (
            <div className="camera-brightness-controls">
              <div className="brightness-header">
                <span className="brightness-label">
                  <svg
                    width="13"
                    height="13"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2.2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <circle cx="12" cy="12" r="5" />
                    <line x1="12" y1="1" x2="12" y2="3" />
                    <line x1="12" y1="21" x2="12" y2="23" />
                    <line x1="4.22" y1="4.22" x2="5.64" y2="5.64" />
                    <line x1="18.36" y1="18.36" x2="19.78" y2="19.78" />
                    <line x1="1" y1="12" x2="3" y2="12" />
                    <line x1="21" y1="12" x2="23" y2="12" />
                    <line x1="4.22" y1="19.78" x2="5.64" y2="18.36" />
                    <line x1="18.36" y1="5.64" x2="19.78" y2="4.22" />
                  </svg>
                  Brightness: <strong>{brightness}%</strong>
                </span>
                <div className="brightness-presets">
                  {[100, 135, 170, 200].map((level) => (
                    <button
                      key={level}
                      type="button"
                      className={`brightness-preset-btn ${brightness === level ? 'is-active' : ''}`}
                      onClick={() => setBrightness(level)}
                    >
                      {level === 100
                        ? '1x'
                        : level === 135
                          ? 'Boost'
                          : level === 170
                            ? 'High'
                            : 'Max'}
                    </button>
                  ))}
                </div>
              </div>
              <input
                type="range"
                min="80"
                max="220"
                step="5"
                value={brightness}
                onChange={(e) => setBrightness(Number(e.target.value))}
                className="brightness-range-slider"
                aria-label="Adjust camera preview brightness"
              />
            </div>
          )}
        </div>
      </article>

      <div className="signal-readings-grid">
        {(isSimulating || status === 'Simulation stopped') && (
          <div className="signal-error signal-simulated-banner">
            SIMULATED DEMONSTRATION DATA: These values are synthetically generated for testing only
            and are never stored as real physiological history.
          </div>
        )}

        {renderMetricCategory({
          categoryLabel: 'CATEGORY 1 · CARDIOVASCULAR MONITORING',
          metricLabel: 'HEART RATE',
          reading: readings.pulseRate,
          unit: 'bpm',
          history: signalHistory.pulseRate,
          type: 'pulse',
          unavailableMessage:
            'Unavailable · Heart rate requires stable facial lighting and low motion.'
        })}

        {renderMetricCategory({
          categoryLabel: 'CATEGORY 2 · RESPIRATORY MONITORING',
          metricLabel: 'BREATHING RATE',
          reading: readings.breathingRate,
          unit: 'br/min',
          history: signalHistory.breathingRate,
          type: 'breathing',
          unavailableMessage:
            'Unavailable · Breathing rate requires steady chest/face visibility during capture.'
        })}

        {renderMetricCategory({
          categoryLabel: 'CATEGORY 3 · HEART RATE VARIABILITY',
          metricLabel: 'HRV · RMSSD',
          reading: readings.hrv,
          unit: 'ms',
          history: signalHistory.hrv,
          type: 'hrv',
          unavailableMessage:
            'Unavailable · Valid HRV requires >= 15s of clean (>= 20 Hz, confidence >= 40%) beat-to-beat intervals or a 60s native window. Never computed from average BPM.'
        })}

        <article
          className={`signal-reading signal-analytics-card ${isAnalyticsActive ? 'is-active' : ''}`}
        >
          <div className="signal-category-header">
            <span className="signal-category-eyebrow">
              CATEGORY 4 · PULSE SIGNAL &amp; TREND ANALYSIS
            </span>
            <span className={`signal-source-badge ${isAnalyticsSimulated ? 'is-simulated' : ''}`}>
              {isAnalyticsSimulated ? 'Simulated · Derived' : 'Derived Analytics · Non-Diagnostic'}
            </span>
          </div>

          <div className="signal-reading-header">
            <span className="card-label">SIGNAL QUALITY &amp; PATTERNS</span>
            {isAnalyticsActive && (
              <span
                className={`status-pill ${pulseSignalAnalytics.analytical_status === 'ready' ? 'pill-stable' : 'pill-calibrating'}`}
                style={{
                  fontSize: '11px',
                  padding: '2px 8px',
                  backgroundColor:
                    pulseSignalAnalytics.analytical_status === 'ready'
                      ? 'rgba(34, 197, 94, 0.2)'
                      : 'rgba(234, 179, 8, 0.2)',
                  color: pulseSignalAnalytics.analytical_status === 'ready' ? '#86efac' : '#fde047',
                  borderRadius: '12px'
                }}
              >
                {pulseSignalAnalytics.analytical_status === 'ready' ? '● Ready' : '○ Calibrating'}
              </span>
            )}
          </div>

          {renderTrendChart('Camera pulse waveform', pulseWaveform, 'waveform')}

          {isAnalyticsActive ? (
            <>
              <div className="signal-analytics-metrics">
                <div className="signal-analytics-tile">
                  <span>Pulse Quality</span>
                  <strong>
                    {pulseSignalAnalytics.pulse_signal_quality != null
                      ? `${pulseSignalAnalytics.pulse_signal_quality}%`
                      : 'Unavailable'}
                  </strong>
                </div>
                <div className="signal-analytics-tile">
                  <span>Signal Stability</span>
                  <strong>
                    {pulseSignalAnalytics.signal_stability != null
                      ? `${pulseSignalAnalytics.signal_stability}%`
                      : 'Unavailable'}
                  </strong>
                </div>
                <div className="signal-analytics-tile">
                  <span>Consistency</span>
                  <strong>
                    {pulseSignalAnalytics.measurement_consistency != null
                      ? `${pulseSignalAnalytics.measurement_consistency}%`
                      : 'Calibrating'}
                  </strong>
                </div>
                <div className="signal-analytics-tile">
                  <span>HR / HRV Trend</span>
                  <strong>
                    {formatTrendLabel(pulseSignalAnalytics.heart_rate_trend)} /{' '}
                    {formatTrendLabel(pulseSignalAnalytics.hrv_trend)}
                  </strong>
                </div>
              </div>
              {pulseSignalAnalytics.sampling_rate_hz != null && (
                <div className="signal-telemetry-meta">
                  <span>Pulse trace cadence: {pulseSignalAnalytics.sampling_rate_hz} Hz</span>
                  <span>
                    HRV source: {formatHrvMethod(pulseSignalAnalytics.hrv_derivation_method)}
                  </span>
                </div>
              )}
              {displayedAnalyticsNotes.length > 0 && (
                <ul className="signal-analytics-notes">
                  {displayedAnalyticsNotes.map((note) => (
                    <li key={note}>{note}</li>
                  ))}
                </ul>
              )}
            </>
          ) : (
            <p className="signal-reading-waiting">
              {isSessionComplete
                ? 'Unavailable · Insufficient pulse-wave samples were captured for signal quality or trend analysis.'
                : 'Pulse signal quality, stability, consistency, and trend indicators derive strictly from captured camera pulse waves (not medical diagnoses).'}
            </p>
          )}
        </article>
      </div>

      <article className="info-card signal-disclaimer">
        <span className="card-label">CAMERA-ONLY SCOPE &amp; LIMITATIONS</span>

        <p>
          These readings come exclusively from your camera-based optical signal and non-diagnostic
          pulse analytics. SmartSpectra camera rPPG cannot measure electrodermal activity (EDA),
          blood pressure, body temperature, blood glucose, or SpO2. Camera readings do not replace
          clinical monitoring equipment or medical evaluation.
        </p>
      </article>
    </section>
  )
}

export default SignalMonitor

import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { decodeMetrics } from '@smartspectra/node-sdk/messages'
import sdkConstants from '../node_modules/@smartspectra/node-sdk/js/constants.js'
import {
  analyzePulseSignalAndTrends,
  computePulseWaveHrvFromTrace,
  parseSdkTimestampMs,
  type PulseWaveSample
} from '../src/renderer/src/services/pulseAnalysis.ts'
import { buildSessionSummary } from '../src/renderer/src/services/sessionManager.ts'

const { breathingMetrics, cardioMetrics } = sdkConstants

function generateModulatedPulseTrace(params: {
  durationSec: number
  sampleRateHz: number
  intervalsMs: number[]
  confidence?: number
  gapAfterSec?: number
  gapDurationMs?: number
  startMs?: number
}): PulseWaveSample[] {
  const {
    durationSec,
    sampleRateHz,
    intervalsMs,
    confidence = 92,
    gapAfterSec,
    gapDurationMs = 0,
    startMs = 1_770_000_000_000
  } = params

  // Build synthetic systolic peak centers using alternating/modulated NN intervals
  const peakTimesMs: number[] = []
  let cursor = 500
  let idx = 0
  while (cursor < durationSec * 1000) {
    peakTimesMs.push(cursor)
    cursor += intervalsMs[idx % intervalsMs.length]
    idx += 1
  }

  const dtMs = 1000 / sampleRateHz
  const samples: PulseWaveSample[] = []
  const totalMs = durationSec * 1000

  for (let t = 0; t <= totalMs; t += dtMs) {
    if (gapAfterSec != null && t > gapAfterSec * 1000 && t < gapAfterSec * 1000 + gapDurationMs) {
      continue
    }
    // Sharp Gaussian systolic peaks over zero baseline so parabolic interpolation recovers exact peak times
    let val = 0
    for (const pk of peakTimesMs) {
      const dist = t - pk
      if (Math.abs(dist) < 250) {
        val += Math.exp(-(dist * dist) / (2 * 65 * 65))
      }
    }
    samples.push({
      value: val,
      confidence,
      stable: confidence >= 40,
      timestampMs: startMs + t
    })
  }
  return samples
}

describe('SmartSpectra Camera SDK Metric Scope', () => {
  it('requests camera-only cardio and breathing metrics and never requests EDA', () => {
    const requested = new Set([...breathingMetrics, ...cardioMetrics])
    // 15: PULSE_RATE, 16: ARTERIAL_PRESSURE_TRACE, 17: HRV
    assert.equal(requested.has(15), true)
    assert.equal(requested.has(16), true)
    assert.equal(requested.has(17), true)
    // EDA / skin conductance (23+) must never be requested
    assert.equal(requested.has(23), false)
    assert.equal(typeof decodeMetrics, 'function')
  })
})

describe('Pulse-Wave IBI HRV Calculation & Signal Validation', () => {
  it('normalizes SmartSpectra microsecond timestamps to epoch milliseconds', () => {
    assert.equal(parseSdkTimestampMs(1_770_000_000_123_456), 1_770_000_000_123.456)
    assert.equal(parseSdkTimestampMs(1_770_000_000_123), 1_770_000_000_123)
    assert.equal(parseSdkTimestampMs(null), null)
    assert.equal(parseSdkTimestampMs(-5), null)
  })

  it('derives accurate RMSSD from genuine 30 Hz camera-like pulse peaks and cross-checks pulse rate', () => {
    // Alternating NN intervals: 800ms, 860ms => successive difference = 60ms => true RMSSD = 60.0 ms, ~72.3 bpm
    const trace = generateModulatedPulseTrace({
      durationSec: 36,
      sampleRateHz: 30,
      intervalsMs: [800, 860],
      confidence: 92
    })

    const result = computePulseWaveHrvFromTrace({
      samples: trace,
      latestPulseRateBpm: 72.3,
      latestPulseConfidence: 94
    })

    assert.ok(result !== null)
    assert.equal(result.derivationMethod, 'pulse_wave_ibi')
    assert.equal(result.stable, true)
    assert.ok(result.confidence >= 50)
    assert.ok(
      result.rmssd >= 52 && result.rmssd <= 68,
      `Expected RMSSD near 60ms, got ${result.rmssd}`
    )
    assert.ok(result.validPairs >= 18)
    assert.ok(result.windowSeconds >= 25)
  })

  it('keeps short 16-20s windows in calibrating status without promoting to valid', () => {
    const trace = generateModulatedPulseTrace({
      durationSec: 18,
      sampleRateHz: 30,
      intervalsMs: [790, 845],
      confidence: 92
    })

    const result = computePulseWaveHrvFromTrace({
      samples: trace,
      latestPulseRateBpm: 73.4,
      latestPulseConfidence: 90
    })

    assert.ok(result !== null)
    assert.equal(result.stable, false)
    assert.ok(result.confidence < 50)
  })

  it('never fabricates HRV from flat/unmodulated waveforms or ultra-short windows', () => {
    const flatSamples: PulseWaveSample[] = Array.from({ length: 1000 }, (_, i) => ({
      value: 0.5,
      confidence: 95,
      stable: true,
      timestampMs: 1_770_000_000_000 + i * 33.3
    }))

    assert.equal(
      computePulseWaveHrvFromTrace({ samples: flatSamples, latestPulseRateBpm: 70 }),
      null
    )

    const shortTrace = generateModulatedPulseTrace({
      durationSec: 10,
      sampleRateHz: 30,
      intervalsMs: [800, 860]
    })
    assert.equal(
      computePulseWaveHrvFromTrace({ samples: shortTrace, latestPulseRateBpm: 72 }),
      null
    )
  })

  it('rejects poor-quality confidence streams, low FPS (< 20 Hz), and HR mismatches', () => {
    const lowConfTrace = generateModulatedPulseTrace({
      durationSec: 36,
      sampleRateHz: 30,
      intervalsMs: [800, 860],
      confidence: 25
    })
    assert.equal(
      computePulseWaveHrvFromTrace({ samples: lowConfTrace, latestPulseRateBpm: 72 }),
      null
    )

    const lowFpsTrace = generateModulatedPulseTrace({
      durationSec: 36,
      sampleRateHz: 12,
      intervalsMs: [800, 860],
      confidence: 92
    })
    assert.equal(
      computePulseWaveHrvFromTrace({ samples: lowFpsTrace, latestPulseRateBpm: 72 }),
      null
    )

    const validRateTrace = generateModulatedPulseTrace({
      durationSec: 36,
      sampleRateHz: 30,
      intervalsMs: [800, 860],
      confidence: 92
    })
    // Detected peaks match ~72 bpm, so reported 120 bpm fails optical coherence check
    assert.equal(
      computePulseWaveHrvFromTrace({ samples: validRateTrace, latestPulseRateBpm: 120 }),
      null
    )
  })

  it('handles frame timestamp interruptions gracefully without bridging across large gaps', () => {
    const gappedTrace = generateModulatedPulseTrace({
      durationSec: 36,
      sampleRateHz: 30,
      intervalsMs: [800, 860],
      confidence: 92,
      gapAfterSec: 18,
      gapDurationMs: 600
    })

    const result = computePulseWaveHrvFromTrace({
      samples: gappedTrace,
      latestPulseRateBpm: 72.3,
      latestPulseConfidence: 92
    })

    // Segments remain isolated across the 600ms interruption so RMSSD is NOT inflated across the gap
    assert.ok(result !== null)
    assert.ok(
      result.rmssd >= 52 && result.rmssd <= 68,
      `Expected RMSSD ~60ms without bridging gap, got ${result.rmssd}`
    )

    // Choppy stream where every segment is < 4s fails minimum segment continuity check
    const choppyTrace: PulseWaveSample[] = []
    for (let block = 0; block < 10; block += 1) {
      const segStart = 1_770_000_000_000 + block * 4000
      choppyTrace.push(
        ...generateModulatedPulseTrace({
          durationSec: 3,
          sampleRateHz: 30,
          intervalsMs: [800, 860],
          startMs: segStart
        })
      )
    }
    assert.equal(
      computePulseWaveHrvFromTrace({ samples: choppyTrace, latestPulseRateBpm: 72.3 }),
      null
    )
  })
})

describe('Category 4: Pulse Signal & Trend Analysis + Session Summary', () => {
  it('computes non-diagnostic signal quality, stability, consistency, and trend directions', () => {
    const trace = generateModulatedPulseTrace({
      durationSec: 30,
      sampleRateHz: 30,
      intervalsMs: [810, 850],
      confidence: 91
    })

    const { analytics, waveformPoints } = analyzePulseSignalAndTrends({
      source: 'smartspectra_live',
      pulseSamples: trace,
      pulseHistory: [70, 71, 75, 77],
      hrvHistory: [48, 46, 40, 38],
      pulseReading: {
        value: 77,
        confidence: 92,
        stable: true,
        validity: 'valid'
      },
      breathingReading: {
        value: 15,
        confidence: 90,
        stable: true,
        validity: 'valid'
      },
      hrvReading: {
        value: 38,
        confidence: 88,
        stable: true,
        validity: 'valid',
        derivationMethod: 'pulse_wave_ibi',
        windowSeconds: 30,
        validIntervals: 32
      },
      historicalBaseline: {
        heart_rate: 71,
        session_count: 4
      }
    })

    assert.equal(analytics.analytical_status, 'ready')
    assert.ok((analytics.pulse_signal_quality ?? 0) >= 85)
    assert.ok((analytics.signal_stability ?? 0) >= 85)
    assert.ok((analytics.measurement_consistency ?? 0) >= 50)
    assert.equal(analytics.heart_rate_trend, 'rising')
    assert.equal(analytics.hrv_trend, 'easing')
    assert.equal(analytics.hrv_derivation_method, 'pulse_wave_ibi')
    assert.ok(waveformPoints.length >= 6)
    assert.ok(analytics.notes.some((n) => n.includes('saved baseline')))
  })

  it('builds 4-category SessionSummary preserving unavailable state without fabricating numbers', () => {
    const { analytics } = analyzePulseSignalAndTrends({
      source: 'smartspectra_live',
      pulseSamples: [],
      pulseHistory: [72, 72, 73, 73],
      hrvHistory: [],
      pulseReading: { value: 73, confidence: 88, stable: true },
      breathingReading: { value: 15, confidence: 86, stable: true },
      hrvReading: null
    })

    const summary = buildSessionSummary({
      sessionId: 'cat-4-test',
      startedAtMs: 1_770_000_000_000,
      endedAtMs: 1_770_000_048_000,
      source: 'smartspectra_live',
      readings: {
        pulseRate: {
          value: 73,
          confidence: 88,
          stable: true,
          timestamp: 1_770_000_048_000,
          source: 'smartspectra_live'
        },
        breathingRate: {
          value: 15,
          confidence: 86,
          stable: true,
          timestamp: 1_770_000_048_000,
          source: 'smartspectra_live'
        },
        hrv: null
      },
      signalAnalytics: analytics
    })

    const hrvItem = summary.measurements.find((m) => m.measurement_type === 'hrv_rmssd')
    assert.ok(hrvItem)
    assert.equal(hrvItem.value, null)
    assert.equal(hrvItem.validity, 'unavailable')
    assert.equal(hrvItem.derivation_method, 'unavailable')
    assert.equal(summary.has_valid_measurements, true)
    assert.equal(summary.signal_analytics?.hrv_trend, 'unavailable')
  })
})

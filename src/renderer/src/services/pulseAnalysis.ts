import type {
  AnalyticalStatus,
  HrvDerivationMethod,
  MeasurementSource,
  PulseSignalAnalytics,
  TrendDirection
} from '../types/session'

export interface PulseWaveSample {
  value: number
  confidence: number | null
  stable: boolean | null
  timestampMs: number
}

export interface SignalSnapshot {
  value: number | null
  confidence: number | null
  stable: boolean | null
  timestamp?: number | null
  validity?: 'valid' | 'calibrating' | 'insufficient' | 'unavailable'
  derivationMethod?: HrvDerivationMethod
  windowSeconds?: number | null
  validIntervals?: number | null
}

export interface HrvDerivedResult {
  rmssd: number
  sdnn: number
  meanNn: number
  confidence: number
  stable: boolean
  timestampMs: number
  windowSeconds: number
  validIntervals: number
  validPairs: number
  retentionRate: number
  samplingRateHz: number
  derivationMethod: 'pulse_wave_ibi'
}

const MIN_SAMPLE_RATE_HZ = 19.5
const MAX_GAP_MS = 120
const MIN_SEGMENT_DURATION_MS = 4000
const MIN_IBI_MS = 300 // 200 bpm ceiling
const MAX_IBI_MS = 1500 // 40 bpm floor
const MAX_MEDIAN_DEVIATION_RATIO = 0.25
const MIN_TRACE_CONFIDENCE = 40
const VALID_HRV_CONFIDENCE = 50
const MIN_PRELIM_WINDOW_SECONDS = 15
const MIN_PRELIM_NN_PAIRS = 10
const MIN_VALID_WINDOW_SECONDS = 25
const MIN_VALID_NN_PAIRS = 18
const MIN_RETENTION_FOR_VALID = 0.65

/**
 * Parses SmartSpectra timestamps (Unix microseconds, JS milliseconds, or protobuf Long-coerced values)
 * into fractional milliseconds while preserving sub-millisecond timing accuracy.
 */
export function parseSdkTimestampMs(rawTimestamp: unknown): number | null {
  if (rawTimestamp == null) return null
  const num = Number(rawTimestamp)
  if (!Number.isFinite(num) || num <= 0) return null
  return num > 1e14 ? num / 1000 : num
}

function computeMedian(values: number[]): number {
  if (values.length === 0) return 0
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid]
}

function computeMean(values: number[]): number {
  if (values.length === 0) return 0
  return values.reduce((acc, v) => acc + v, 0) / values.length
}

function computeStdDev(values: number[], mean?: number): number {
  if (values.length < 2) return 0
  const mu = mean ?? computeMean(values)
  const variance = values.reduce((acc, v) => acc + (v - mu) ** 2, 0) / values.length
  return Math.sqrt(variance)
}

/**
 * Splits continuous pulse-wave samples into contiguous segments where confidence >= 40
 * and consecutive sample spacing has no gaps > 120ms.
 */
function segmentValidPulseTrace(samples: PulseWaveSample[]): {
  segments: PulseWaveSample[][]
  samplingRateHz: number | null
  acceptedRatio: number
} {
  if (samples.length === 0) {
    return { segments: [], samplingRateHz: null, acceptedRatio: 0 }
  }

  const ordered = [...samples]
    .filter((s) => Number.isFinite(s.value) && Number.isFinite(s.timestampMs) && s.timestampMs > 0)
    .sort((a, b) => a.timestampMs - b.timestampMs)

  const segments: PulseWaveSample[][] = []
  const validDts: number[] = []
  let current: PulseWaveSample[] = []
  let acceptedCount = 0

  for (const sample of ordered) {
    const confOk = sample.confidence == null || sample.confidence >= MIN_TRACE_CONFIDENCE
    if (!confOk) {
      if (current.length > 0) {
        segments.push(current)
        current = []
      }
      continue
    }

    acceptedCount += 1

    if (current.length > 0) {
      const prev = current[current.length - 1]
      const dt = sample.timestampMs - prev.timestampMs
      if (dt <= 0) {
        continue // deduplicate identical timestamps
      }
      if (dt > MAX_GAP_MS) {
        segments.push(current)
        current = [sample]
        continue
      }
      validDts.push(dt)
    }
    current.push(sample)
  }

  if (current.length > 0) {
    segments.push(current)
  }

  const medianDt = computeMedian(validDts)
  const samplingRateHz = medianDt > 0 ? 1000 / medianDt : null
  const acceptedRatio = ordered.length > 0 ? acceptedCount / ordered.length : 0

  return { segments, samplingRateHz, acceptedRatio }
}

/**
 * Applies zero-phase moving-average baseline removal (~0.7s) and 3-tap smoothing,
 * then extracts systolic peak times with 3-point parabolic sub-sample interpolation.
 */
function detectSegmentPeakTimesMs(segment: PulseWaveSample[], samplingRateHz: number): number[] {
  if (segment.length < 15) return []

  const spanMs = segment[segment.length - 1].timestampMs - segment[0].timestampMs
  if (spanMs < MIN_SEGMENT_DURATION_MS) return []

  const halfBaseWin = Math.max(4, Math.round(samplingRateHz * 0.35))
  const detrended = new Array<number>(segment.length)

  for (let i = 0; i < segment.length; i++) {
    const start = Math.max(0, i - halfBaseWin)
    const end = Math.min(segment.length - 1, i + halfBaseWin)
    let sum = 0
    for (let j = start; j <= end; j++) {
      sum += segment[j].value
    }
    detrended[i] = segment[i].value - sum / (end - start + 1)
  }

  // Light 3-tap smoothing [0.25, 0.5, 0.25] to reduce quantization ripple without shifting peaks
  const smoothed = new Array<number>(segment.length)
  smoothed[0] = detrended[0]
  for (let i = 1; i < segment.length - 1; i++) {
    smoothed[i] = 0.25 * detrended[i - 1] + 0.5 * detrended[i] + 0.25 * detrended[i + 1]
  }
  smoothed[segment.length - 1] = detrended[segment.length - 1]

  const std = computeStdDev(smoothed)
  if (!Number.isFinite(std) || std < 1e-6) return []

  const minAmp = 0.3 * std
  const peakTimes: number[] = []

  for (let i = 2; i < smoothed.length - 2; i++) {
    const yPrev = smoothed[i - 1]
    const yCurr = smoothed[i]
    const yNext = smoothed[i + 1]

    if (yCurr >= minAmp && yCurr > yPrev && yCurr >= yNext) {
      // 3-point parabolic sub-sample interpolation
      const denom = yPrev - 2 * yCurr + yNext
      let deltaSamples = 0
      if (Math.abs(denom) > 1e-9) {
        deltaSamples = Math.max(-0.5, Math.min(0.5, (0.5 * (yPrev - yNext)) / denom))
      }

      const localDt =
        deltaSamples >= 0
          ? segment[i + 1].timestampMs - segment[i].timestampMs
          : segment[i].timestampMs - segment[i - 1].timestampMs
      const refinedTimeMs = segment[i].timestampMs + deltaSamples * localDt

      if (peakTimes.length === 0) {
        peakTimes.push(refinedTimeMs)
      } else {
        const sinceLast = refinedTimeMs - peakTimes[peakTimes.length - 1]
        if (sinceLast >= MIN_IBI_MS) {
          peakTimes.push(refinedTimeMs)
        } else if (yCurr > smoothed[i - 1]) {
          // Within refractory window; replace previous peak only if this peak is clearly stronger
          const prevIdxSample = peakTimes.length - 1
          if (sinceLast < MIN_IBI_MS * 0.6) {
            peakTimes[prevIdxSample] = refinedTimeMs
          }
        }
      }
    }
  }

  return peakTimes
}

/**
 * Computes RMSSD strictly from validated beat-to-beat pulse-wave intervals extracted from
 * SmartSpectra's `metrics.cardio.arterialPressureTrace`. Never derives HRV from average BPM.
 * Returns null if the signal lacks sufficient sampling rate, confidence, duration, or clean beats.
 */
export function computePulseWaveHrvFromTrace(params: {
  samples: PulseWaveSample[]
  latestPulseRateBpm?: number | null
  latestPulseConfidence?: number | null
}): HrvDerivedResult | null {
  const { samples, latestPulseRateBpm, latestPulseConfidence } = params
  if (samples.length < 300) return null

  const { segments, samplingRateHz } = segmentValidPulseTrace(samples)
  if (!samplingRateHz || samplingRateHz < MIN_SAMPLE_RATE_HZ) {
    return null
  }

  const validSegments = segments.filter(
    (seg) => seg[seg.length - 1].timestampMs - seg[0].timestampMs >= MIN_SEGMENT_DURATION_MS
  )
  if (validSegments.length === 0) return null

  // Collect candidate beat-to-beat intervals preserving segment boundaries so gaps are never bridged
  const segmentIntervalLists: number[][] = []
  let totalValidTraceMs = 0
  const acceptedConfidences: number[] = []
  let latestTimestampMs = 0

  for (const seg of validSegments) {
    totalValidTraceMs += seg[seg.length - 1].timestampMs - seg[0].timestampMs
    latestTimestampMs = Math.max(latestTimestampMs, seg[seg.length - 1].timestampMs)
    for (const s of seg) {
      if (s.confidence != null) {
        acceptedConfidences.push(s.confidence)
      }
    }

    const peakTimes = detectSegmentPeakTimesMs(seg, samplingRateHz)
    if (peakTimes.length < 3) continue

    const segIntervals: number[] = []
    for (let i = 1; i < peakTimes.length; i++) {
      const ibi = peakTimes[i] - peakTimes[i - 1]
      segIntervals.push(ibi)
    }
    segmentIntervalLists.push(segIntervals)
  }

  const windowSeconds = Number((totalValidTraceMs / 1000).toFixed(1))
  if (windowSeconds < MIN_PRELIM_WINDOW_SECONDS) return null

  const allInRangeIbis = segmentIntervalLists
    .flat()
    .filter((ibi) => ibi >= MIN_IBI_MS && ibi <= MAX_IBI_MS)
  if (allInRangeIbis.length < MIN_PRELIM_NN_PAIRS + 1) return null

  const medianIbi = computeMedian(allInRangeIbis)
  const totalCandidateCount = segmentIntervalLists.reduce((acc, lst) => acc + lst.length, 0)

  // Cross-check derived beat rate against active optical pulseRate when reliable
  if (
    latestPulseRateBpm != null &&
    latestPulseRateBpm > 0 &&
    (latestPulseConfidence == null || latestPulseConfidence >= MIN_TRACE_CONFIDENCE)
  ) {
    const derivedBpm = 60000 / medianIbi
    if (Math.abs(derivedBpm - latestPulseRateBpm) > 10) {
      return null
    }
  }

  // Filter ectopic / artifact intervals and compute consecutive clean NN pairs without bridging gaps
  const cleanIntervals: number[] = []
  const successiveDiffsSq: number[] = []

  for (const segIntervals of segmentIntervalLists) {
    let prevCleanIbi: number | null = null
    for (const ibi of segIntervals) {
      const inPhysiologicalRange = ibi >= MIN_IBI_MS && ibi <= MAX_IBI_MS
      const nearMedian = Math.abs(ibi - medianIbi) / medianIbi <= MAX_MEDIAN_DEVIATION_RATIO

      if (!inPhysiologicalRange || !nearMedian) {
        prevCleanIbi = null
        continue
      }

      cleanIntervals.push(ibi)
      if (prevCleanIbi !== null) {
        const diff = ibi - prevCleanIbi
        if (Math.abs(diff) / medianIbi <= MAX_MEDIAN_DEVIATION_RATIO) {
          successiveDiffsSq.push(diff * diff)
        }
      }
      prevCleanIbi = ibi
    }
  }

  const validPairs = successiveDiffsSq.length
  if (validPairs < MIN_PRELIM_NN_PAIRS) return null

  const rmssd = Math.sqrt(computeMean(successiveDiffsSq))
  if (!Number.isFinite(rmssd) || rmssd < 1 || rmssd > 300) return null

  const meanNn = computeMean(cleanIntervals)
  const sdnn = computeStdDev(cleanIntervals, meanNn)
  const retentionRate = totalCandidateCount > 0 ? cleanIntervals.length / totalCandidateCount : 0
  const rawMeanConf =
    acceptedConfidences.length > 0 ? computeMean(acceptedConfidences) : MIN_TRACE_CONFIDENCE

  const qualityFactor =
    0.55 + 0.45 * Math.min(1, windowSeconds / 45) * Math.min(1, retentionRate / 0.85)
  let confidence = Math.round(rawMeanConf * qualityFactor)

  const meetsValidCriteria =
    validPairs >= MIN_VALID_NN_PAIRS &&
    windowSeconds >= MIN_VALID_WINDOW_SECONDS &&
    retentionRate >= MIN_RETENTION_FOR_VALID &&
    confidence >= VALID_HRV_CONFIDENCE

  if (!meetsValidCriteria) {
    confidence = Math.min(confidence, VALID_HRV_CONFIDENCE - 2)
  }

  return {
    rmssd: Number(rmssd.toFixed(1)),
    sdnn: Number(sdnn.toFixed(1)),
    meanNn: Number(meanNn.toFixed(1)),
    confidence: Math.max(1, Math.min(99, confidence)),
    stable: meetsValidCriteria,
    timestampMs: latestTimestampMs,
    windowSeconds,
    validIntervals: cleanIntervals.length,
    validPairs,
    retentionRate: Number(retentionRate.toFixed(2)),
    samplingRateHz: Number(samplingRateHz.toFixed(1)),
    derivationMethod: 'pulse_wave_ibi'
  }
}

function computeSeriesTrend(values: number[], thresholdDelta: number): TrendDirection {
  if (values.length < 4) return 'insufficient'
  const half = Math.floor(values.length / 2)
  const firstHalf = computeMean(values.slice(0, half))
  const secondHalf = computeMean(values.slice(half))
  const delta = secondHalf - firstHalf
  if (delta > thresholdDelta) return 'rising'
  if (delta < -thresholdDelta) return 'easing'
  return 'steady'
}

/**
 * Computes Category 4 non-diagnostic pulse signal quality, stability, consistency, and trend indicators
 * strictly from captured camera signals (never fabricating physiological measurements).
 */
export function analyzePulseSignalAndTrends(params: {
  source: MeasurementSource | null
  pulseSamples: PulseWaveSample[]
  pulseHistory: number[]
  hrvHistory: number[]
  pulseReading: SignalSnapshot | null
  breathingReading: SignalSnapshot | null
  hrvReading: SignalSnapshot | null
  validationHint?: string | null
  historicalBaseline?: { heart_rate?: number; hrv_rmssd?: number; session_count?: number } | null
}): { analytics: PulseSignalAnalytics; waveformPoints: number[] } {
  const {
    source,
    pulseSamples,
    pulseHistory,
    hrvHistory,
    pulseReading,
    breathingReading,
    hrvReading,
    validationHint,
    historicalBaseline
  } = params

  const { segments, samplingRateHz, acceptedRatio } = segmentValidPulseTrace(pulseSamples)

  // Downsampled pulse waveform for visualization (only from genuine trace samples)
  const recentSamples = pulseSamples.slice(-180)
  const waveformPoints =
    recentSamples.length >= 6
      ? recentSamples
          .filter((_, idx) => recentSamples.length <= 90 || idx % 2 === 0)
          .map((s) => s.value)
      : []

  const traceConfs = pulseSamples
    .map((s) => s.confidence)
    .filter((c): c is number => c != null && Number.isFinite(c))

  const avgTraceConf = traceConfs.length > 0 ? computeMean(traceConfs) : null
  const readingConfs = [
    pulseReading?.confidence,
    breathingReading?.confidence,
    hrvReading?.confidence
  ].filter((c): c is number => c != null && Number.isFinite(c))
  const pulseSignalQuality =
    avgTraceConf != null
      ? Math.round(avgTraceConf)
      : readingConfs.length > 0
        ? Math.round(computeMean(readingConfs))
        : null

  // Signal stability: combines stable fraction across trace & readings and continuity
  let signalStability: number | null = null
  if (pulseSamples.length > 0) {
    const stableTraceCount = pulseSamples.filter(
      (s) => s.stable === true || (s.confidence != null && s.confidence >= 40)
    ).length
    const traceStableRatio = stableTraceCount / pulseSamples.length
    const gapPenalty = segments.length > 1 ? Math.max(0.65, 1 - (segments.length - 1) * 0.08) : 1
    signalStability = Math.round(
      Math.max(0, Math.min(100, traceStableRatio * 100 * acceptedRatio * gapPenalty))
    )
  } else if (pulseReading?.value != null || breathingReading?.value != null) {
    const stableFlags = [pulseReading, breathingReading, hrvReading]
      .filter((r) => r?.value != null)
      .map((r) => (r?.stable || r?.validity === 'valid' ? 100 : (r?.confidence ?? 30)))
    signalStability = stableFlags.length > 0 ? Math.round(computeMean(stableFlags)) : null
  }

  // Measurement consistency from intra-session heart-rate dispersion (CV-based)
  let measurementConsistency: number | null = null
  if (pulseHistory.length >= 3) {
    const meanHr = computeMean(pulseHistory)
    const stdHr = computeStdDev(pulseHistory, meanHr)
    const cv = meanHr > 0 ? stdHr / meanHr : 0
    measurementConsistency = Math.round(
      Math.max(0, Math.min(100, (1 - Math.min(0.25, cv) / 0.25) * 100))
    )
  }

  const heartRateTrend: TrendDirection = computeSeriesTrend(pulseHistory, 2.5)
  const hrvTrend: TrendDirection =
    hrvReading?.value != null && hrvHistory.length >= 2
      ? hrvHistory.length >= 4
        ? computeSeriesTrend(hrvHistory, 3.0)
        : 'steady'
      : 'unavailable'

  const hrvDerivationMethod: HrvDerivationMethod =
    hrvReading?.value != null
      ? (hrvReading.derivationMethod ?? 'smartspectra_native')
      : 'unavailable'

  let analyticalStatus: AnalyticalStatus = 'unavailable'
  if (pulseSignalQuality != null || pulseHistory.length > 0 || waveformPoints.length > 0) {
    analyticalStatus =
      (pulseSignalQuality ?? 0) >= 40 && (signalStability ?? 0) >= 40 ? 'ready' : 'calibrating'
  }

  const notes: string[] = []
  if (source === 'development_simulation') {
    notes.push('Analytics reflect synthetic simulation values, not live camera physiology.')
  }
  if (validationHint) {
    notes.push(`Capture quality advisory: ${validationHint}`)
  }
  if (samplingRateHz != null && samplingRateHz < MIN_SAMPLE_RATE_HZ) {
    notes.push(
      `Frame cadence (${samplingRateHz.toFixed(1)} Hz) is below the 20 Hz threshold required for pulse-wave HRV.`
    )
  }
  if (
    historicalBaseline?.heart_rate != null &&
    pulseReading?.value != null &&
    (historicalBaseline.session_count ?? 0) >= 1
  ) {
    const delta = Number((pulseReading.value - historicalBaseline.heart_rate).toFixed(1))
    const sign = delta >= 0 ? '+' : ''
    notes.push(
      `Pulse is ${sign}${delta} bpm vs your ${historicalBaseline.session_count}-session saved baseline (${historicalBaseline.heart_rate} bpm).`
    )
  }
  if (hrvDerivationMethod === 'pulse_wave_ibi' && hrvReading?.windowSeconds != null) {
    notes.push(
      `HRV (RMSSD) derived from ${hrvReading.validIntervals ?? 0} quality-filtered pulse-wave intervals over ${hrvReading.windowSeconds}s.`
    )
  } else if (hrvDerivationMethod === 'smartspectra_native') {
    notes.push('HRV (RMSSD) computed directly by SmartSpectra native HRV calculator.')
  } else if (pulseReading?.value != null) {
    notes.push(
      'HRV remains unavailable until >= 15s of clean (>= 20 Hz, confidence >= 40%) beat-to-beat pulse intervals or a 60s native HRV window are captured.'
    )
  }

  return {
    analytics: {
      pulse_signal_quality: pulseSignalQuality,
      signal_stability: signalStability,
      measurement_consistency: measurementConsistency,
      heart_rate_trend: heartRateTrend,
      hrv_trend: hrvTrend,
      hrv_derivation_method: hrvDerivationMethod,
      hrv_window_seconds: hrvReading?.windowSeconds ?? null,
      hrv_valid_intervals: hrvReading?.validIntervals ?? null,
      sampling_rate_hz: samplingRateHz != null ? Number(samplingRateHz.toFixed(1)) : null,
      analytical_status: analyticalStatus,
      notes
    },
    waveformPoints
  }
}

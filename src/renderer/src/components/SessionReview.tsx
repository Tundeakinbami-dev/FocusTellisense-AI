import React from 'react'
import { ExplainSessionResponse } from '../types/health'
import { SessionSummary } from '../types/session'

interface SessionReviewProps {
  sessionSummary: SessionSummary | null
  explanation: ExplainSessionResponse | null
  isLoading: boolean
  error: string
  aiSharingConsented: boolean
  onRequestExplanation: () => void
  onOpenPrivacy: () => void
  onOpenHealthAssistant: () => void
}

function formatMetricLabel(type: string): string {
  if (type === 'heart_rate') return 'Cardiovascular · Heart Rate'
  if (type === 'breathing_rate') return 'Respiratory · Breathing Rate'
  if (type === 'hrv_rmssd') return 'HRV · RMSSD'
  return type.replace('_', ' ')
}

function formatCapturedAt(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
}

function SessionReview({
  sessionSummary,
  explanation,
  isLoading,
  error,
  aiSharingConsented,
  onRequestExplanation,
  onOpenPrivacy,
  onOpenHealthAssistant
}: SessionReviewProps): React.JSX.Element {
  if (!sessionSummary) {
    return (
      <article className="info-card signal-disclaimer">
        <span className="card-label">SESSION REVIEW &amp; EXPLANATION</span>
        <p>
          Complete a live physiological monitoring session to review validated measurements across
          all four camera categories and request an optional AI explanation.
        </p>
      </article>
    )
  }

  const hasCalibratingReadings =
    !sessionSummary.has_valid_measurements &&
    sessionSummary.source === 'smartspectra_live' &&
    sessionSummary.measurements.some((m) => m.value != null && m.validity === 'calibrating')

  const analytics = sessionSummary.signal_analytics

  return (
    <article className="info-card session-review-card">
      <div className="session-review-header">
        <div>
          <span className="card-label">SESSION REVIEW · {sessionSummary.duration_seconds}S</span>
          <h3>Completed monitoring summary</h3>
        </div>
        <div className="session-review-actions">
          {sessionSummary.has_valid_measurements && aiSharingConsented && (
            <button
              type="button"
              className="primary-button"
              disabled={isLoading}
              onClick={onRequestExplanation}
            >
              {isLoading
                ? 'Generating explanation...'
                : explanation
                  ? 'Refresh explanation'
                  : 'Explain this session'}
            </button>
          )}
          <button
            type="button"
            className={hasCalibratingReadings ? 'primary-button' : 'secondary-button'}
            onClick={onOpenHealthAssistant}
          >
            Ask Health AI →
          </button>
        </div>
      </div>

      <div className="session-metrics-chips">
        {sessionSummary.measurements.map((m) => (
          <div key={m.measurement_type} className={`metric-summary-chip validity-${m.validity}`}>
            <span className="chip-type">{formatMetricLabel(m.measurement_type)}</span>
            <strong>{m.value != null ? `${m.value.toFixed(1)} ${m.unit}` : 'Unavailable'}</strong>
            <small>
              {m.validity}
              {m.signal_quality != null ? ` · ${Math.round(m.signal_quality)}%` : ''}
              {m.derivation_method && m.derivation_method !== 'unavailable'
                ? ` · ${m.derivation_method === 'pulse_wave_ibi' ? 'Pulse-wave IBI' : 'Native SDK'}`
                : ''}
              {formatCapturedAt(m.captured_at) ? ` · ${formatCapturedAt(m.captured_at)}` : ''}
            </small>
          </div>
        ))}
      </div>

      {analytics && analytics.analytical_status !== 'unavailable' && (
        <div className="session-analytics-summary">
          <span className="card-label">
            CATEGORY 4 · PULSE SIGNAL &amp; TREND ANALYSIS (DERIVED · NON-DIAGNOSTIC)
          </span>
          <div className="session-analytics-pills">
            {analytics.pulse_signal_quality != null && (
              <span>
                Pulse Quality: <strong>{analytics.pulse_signal_quality}%</strong>
              </span>
            )}
            {analytics.signal_stability != null && (
              <span>
                Stability: <strong>{analytics.signal_stability}%</strong>
              </span>
            )}
            {analytics.measurement_consistency != null && (
              <span>
                Consistency: <strong>{analytics.measurement_consistency}%</strong>
              </span>
            )}
            <span>
              HR Trend: <strong>{analytics.heart_rate_trend}</strong>
            </span>
            <span>
              HRV Trend: <strong>{analytics.hrv_trend}</strong>
            </span>
          </div>
        </div>
      )}

      {!sessionSummary.has_valid_measurements && (
        <div className="signal-validation-alert" role="status">
          <span className="validation-alert-dot">●</span>
          <span>
            {hasCalibratingReadings
              ? 'Preliminary readings were captured while calibrating (low optical confidence). Click Ask Health AI → to review what these numbers indicate, their limitations, and whether to retake or seek a check-up.'
              : 'Automatic Health AI explanation skipped: no valid live physiological measurements were verified in this session.'}
          </span>
        </div>
      )}

      {sessionSummary.has_valid_measurements && !aiSharingConsented && (
        <div className="consent-inline-notice">
          <span>
            AI data-sharing consent is currently disabled. Your measurements stay local unless you
            enable AI explanations.
          </span>
          <button type="button" className="secondary-button" onClick={onOpenPrivacy}>
            Manage Privacy Consent
          </button>
        </div>
      )}

      {error && (
        <p className="signal-error" role="alert">
          {error} (Monitoring itself remains unaffected.)
        </p>
      )}

      {explanation && (
        <div className="explanation-body">
          <div className="explanation-block">
            <span className="card-label">WHAT THESE MEASUREMENTS REPRESENT</span>
            <p>{explanation.what_measurements_represent}</p>
          </div>
          <div className="explanation-block">
            <span className="card-label">HOW THEY RELATE</span>
            <p>{explanation.how_they_relate}</p>
          </div>
          <div className="explanation-block">
            <span className="card-label">SESSION CHANGES</span>
            <p>{explanation.session_changes_note}</p>
          </div>
          <div className="explanation-block">
            <span className="card-label">QUALITY &amp; LIMITATIONS</span>
            <p>{explanation.quality_limitations}</p>
          </div>
          {explanation.questions_for_doctor.length > 0 && (
            <div className="explanation-block">
              <span className="card-label">QUESTIONS FOR A HEALTHCARE PROFESSIONAL</span>
              <ul className="doctor-questions-list">
                {explanation.questions_for_doctor.map((q) => (
                  <li key={q}>{q}</li>
                ))}
              </ul>
            </div>
          )}
          <p className="health-disclaimer-note">{explanation.disclaimer}</p>
        </div>
      )}
    </article>
  )
}

export default SessionReview

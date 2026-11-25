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
          Complete a live physiological monitoring session to review validated measurements and
          request an optional AI explanation.
        </p>
      </article>
    )
  }

  const hasCalibratingReadings =
    !sessionSummary.has_valid_measurements &&
    sessionSummary.source === 'smartspectra_live' &&
    sessionSummary.measurements.some((m) => m.value != null && m.validity === 'calibrating')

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
            <span className="chip-type">{m.measurement_type.replace('_', ' ')}</span>
            <strong>{m.value != null ? `${m.value.toFixed(1)} ${m.unit}` : 'Unavailable'}</strong>
            <small>
              {m.validity}
              {m.signal_quality != null ? ` · ${Math.round(m.signal_quality)}%` : ''}
            </small>
          </div>
        ))}
      </div>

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

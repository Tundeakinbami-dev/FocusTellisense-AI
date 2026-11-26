import React, { useCallback, useEffect, useState } from 'react'
import { InsightsResponse, SavedSessionRecord } from '../types/health'
import { deleteSavedSession, fetchHealthInsights, listSavedSessions } from '../services/healthApi'

interface MeasurementHistoryProps {
  backendUrl: string
  historyEnabled: boolean
  onOpenPrivacy: () => void
}

function MeasurementHistory({
  backendUrl,
  historyEnabled,
  onOpenPrivacy
}: MeasurementHistoryProps): React.JSX.Element {
  const [sessions, setSessions] = useState<SavedSessionRecord[]>([])
  const [insights, setInsights] = useState<InsightsResponse | null>(null)
  const [loading, setLoading] = useState<boolean>(false)
  const [error, setError] = useState<string>('')

  const refreshHistory = useCallback(async (): Promise<void> => {
    if (!historyEnabled) {
      setSessions([])
      setInsights(null)
      return
    }
    setLoading(true)
    setError('')
    try {
      const [rows, trendInsights] = await Promise.all([
        listSavedSessions(backendUrl),
        fetchHealthInsights(backendUrl)
      ])
      setSessions(rows)
      setInsights(trendInsights)
    } catch (caughtError) {
      setError(
        caughtError instanceof Error
          ? caughtError.message
          : 'Unable to load saved history from Health API.'
      )
    } finally {
      setLoading(false)
    }
  }, [backendUrl, historyEnabled])

  useEffect(() => {
    void Promise.resolve().then(() => refreshHistory())
  }, [refreshHistory])

  const handleDelete = async (sessionId: string): Promise<void> => {
    setError('')
    try {
      await deleteSavedSession(backendUrl, sessionId)
      await refreshHistory()
    } catch (caughtError) {
      setError(caughtError instanceof Error ? caughtError.message : 'Delete failed.')
    }
  }

  if (!historyEnabled) {
    return (
      <article className="info-card">
        <span className="card-label">MEASUREMENT HISTORY · OPT-IN DISABLED</span>
        <h3>History is disabled by default.</h3>
        <p style={{ marginBottom: '12px' }}>
          No completed sessions are persistently stored. You can opt in at any time in Privacy
          Centre without granting external AI sharing permission.
        </p>
        <button type="button" className="secondary-button" onClick={onOpenPrivacy}>
          Manage History Consent
        </button>
      </article>
    )
  }

  return (
    <article className="info-card">
      <div className="session-review-header">
        <div>
          <span className="card-label">OPT-IN MEASUREMENT HISTORY</span>
          <h3>Saved sessions &amp; baseline trends</h3>
        </div>
        <div className="session-review-actions">
          <button
            type="button"
            className="secondary-button"
            disabled={loading}
            onClick={() => void refreshHistory()}
          >
            {loading ? 'Refreshing...' : 'Refresh'}
          </button>
          {sessions.length > 0 && (
            <button
              type="button"
              className="secondary-button"
              onClick={() => void handleDelete('all')}
            >
              Delete all history
            </button>
          )}
        </div>
      </div>

      {error && (
        <p className="signal-error" role="alert">
          {error}
        </p>
      )}

      {insights && (
        <div className="consent-inline-notice" style={{ marginTop: '12px' }}>
          <div>
            <strong>Trend Insights ({insights.session_count} valid sessions):</strong>{' '}
            <span>{insights.summary}</span>
            {Object.keys(insights.averages).length > 0 && (
              <div style={{ marginTop: '6px', fontSize: '12.5px' }}>
                {Object.entries(insights.averages).map(([k, v]) => (
                  <span key={k} style={{ marginRight: '14px' }}>
                    <strong>{k.replace('_', ' ')}:</strong> {v}
                  </span>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {sessions.length === 0 ? (
        <p style={{ marginTop: '14px' }}>
          No saved live sessions yet. Valid live sessions can be saved once completed.
        </p>
      ) : (
        <div className="history-sessions-list">
          {sessions.map((rec) => (
            <div key={rec.session_id} className="history-session-row">
              <div>
                <strong>{new Date(rec.ended_at).toLocaleString()}</strong>
                <small>
                  Duration: {rec.duration_seconds}s ·{' '}
                  {rec.summary.measurements
                    .filter((m) => m.value != null)
                    .map((m) => {
                      const label =
                        m.measurement_type === 'hrv_rmssd'
                          ? 'HRV (RMSSD)'
                          : m.measurement_type.replace('_', ' ')
                      const quality =
                        m.signal_quality != null ? ` (${Math.round(m.signal_quality)}%)` : ''
                      return `${label}: ${m.value} ${m.unit}${quality}`
                    })
                    .join(' · ') || 'No valid readings'}
                  {rec.summary.signal_analytics?.pulse_signal_quality != null
                    ? ` · Signal quality: ${rec.summary.signal_analytics.pulse_signal_quality}%`
                    : ''}
                </small>
              </div>
              <button
                type="button"
                className="secondary-button"
                onClick={() => void handleDelete(rec.session_id)}
              >
                Delete
              </button>
            </div>
          ))}
        </div>
      )}
    </article>
  )
}

export default MeasurementHistory

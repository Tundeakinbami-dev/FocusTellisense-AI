import React, { useCallback, useEffect, useRef, useState } from 'react'
import SignalMonitor from './components/SignalMonitor'
import SessionReview from './components/SessionReview'
import HealthAssistant from './components/HealthAssistant'
import ReminderSettings from './components/ReminderSettings'
import ConsentSettings from './components/ConsentSettings'
import MeasurementHistory from './components/MeasurementHistory'
import SafetyCentre from './components/SafetyCentre'
import { MonitoringProvider } from './context/MonitoringContext'
import { useMonitoring } from './context/useMonitoring'
import {
  ConsentPreferences,
  DEFAULT_CONSENT_PREFERENCES,
  PreferredLanguage,
  ReminderStatus
} from './types/settings'
import { ExplainSessionResponse } from './types/health'
import { HistoricalBaseline } from './context/types'
import {
  explainCompletedSession,
  fetchHealthInsights,
  hasLiveCapturedReadings,
  saveAuthorizedSession,
  syncBackendSettings
} from './services/healthApi'

const CONSENT_STORAGE_KEY = 'focustellisense.consent.v1'

function loadConsentPreferences(): ConsentPreferences {
  try {
    const raw = window.localStorage.getItem(CONSENT_STORAGE_KEY)
    if (!raw) return { ...DEFAULT_CONSENT_PREFERENCES }
    const parsed = JSON.parse(raw) as Partial<ConsentPreferences>
    return {
      aiSharingConsented: Boolean(parsed.aiSharingConsented),
      autoExplainEnabled: Boolean(parsed.autoExplainEnabled && parsed.aiSharingConsented),
      historyEnabled: Boolean(parsed.historyEnabled),
      preferredLanguage:
        (parsed.preferredLanguage as PreferredLanguage | undefined) ||
        DEFAULT_CONSENT_PREFERENCES.preferredLanguage,
      backendUrl:
        typeof parsed.backendUrl === 'string' && parsed.backendUrl.trim()
          ? parsed.backendUrl
          : DEFAULT_CONSENT_PREFERENCES.backendUrl
    }
  } catch {
    return { ...DEFAULT_CONSENT_PREFERENCES }
  }
}

type Page =
  | 'Overview'
  | 'FocusSense'
  | 'Sentinel Safety'
  | 'Signal Monitor'
  | 'Health AI'
  | 'Reminders'
  | 'Privacy Centre'

function AppContent(): React.JSX.Element {
  const [activePage, setActivePage] = useState<Page>('Overview')
  const [focusActive, setFocusActive] = useState(false)
  const [elapsedSeconds, setElapsedSeconds] = useState(0)
  const [reminderStatus, setReminderStatus] = useState<ReminderStatus | null>(null)
  const [consentPreferences, setConsentPreferences] = useState<ConsentPreferences>(() =>
    loadConsentPreferences()
  )
  const [sessionExplanation, setSessionExplanation] = useState<ExplainSessionResponse | null>(null)
  const [explanationLoading, setExplanationLoading] = useState<boolean>(false)
  const [explanationError, setExplanationError] = useState<string>('')
  const [lastAutoChattedSessionId, setLastAutoChattedSessionId] = useState<string | null>(null)
  const [historicalBaseline, setHistoricalBaseline] = useState<HistoricalBaseline | null>(null)
  const lastExplainedSessionIdRef = useRef<string | null>(null)
  const lastSavedSessionIdRef = useRef<string | null>(null)

  const { isMonitoring, isSimulating, readings, mediaStream, latestSessionSummary } =
    useMonitoring()

  const refreshHistoricalBaseline = useCallback(async (): Promise<void> => {
    if (!consentPreferences.historyEnabled) {
      setHistoricalBaseline(null)
      return
    }
    try {
      const insights = await fetchHealthInsights(consentPreferences.backendUrl)
      if (insights.status === 'available') {
        setHistoricalBaseline({
          heart_rate: insights.averages.heart_rate,
          breathing_rate: insights.averages.breathing_rate,
          hrv_rmssd: insights.averages.hrv_rmssd,
          session_count: insights.session_count
        })
      } else {
        setHistoricalBaseline(null)
      }
    } catch {
      // Backend may be offline; live monitoring remains uninterrupted
    }
  }, [consentPreferences.backendUrl, consentPreferences.historyEnabled])

  useEffect(() => {
    void Promise.resolve().then(() => refreshHistoricalBaseline())
  }, [refreshHistoricalBaseline])

  const requestSessionExplanation = useCallback(async (): Promise<void> => {
    if (!latestSessionSummary) return
    setExplanationLoading(true)
    setExplanationError('')
    try {
      const result = await explainCompletedSession({
        baseUrl: consentPreferences.backendUrl,
        aiSharingConsented: consentPreferences.aiSharingConsented,
        preferredLanguage: consentPreferences.preferredLanguage,
        sessionSummary: latestSessionSummary
      })
      setSessionExplanation(result)
    } catch (caughtError) {
      setExplanationError(
        caughtError instanceof Error ? caughtError.message : 'Unable to reach Health AI backend.'
      )
    } finally {
      setExplanationLoading(false)
    }
  }, [
    consentPreferences.aiSharingConsented,
    consentPreferences.backendUrl,
    consentPreferences.preferredLanguage,
    latestSessionSummary
  ])

  // Auto-save valid live session ONLY when measurement history consent is enabled
  useEffect(() => {
    if (
      !latestSessionSummary ||
      !consentPreferences.historyEnabled ||
      !latestSessionSummary.has_valid_measurements ||
      lastSavedSessionIdRef.current === latestSessionSummary.session_id
    ) {
      return
    }
    lastSavedSessionIdRef.current = latestSessionSummary.session_id
    void saveAuthorizedSession({
      baseUrl: consentPreferences.backendUrl,
      historyEnabled: consentPreferences.historyEnabled,
      sessionSummary: latestSessionSummary
    })
      .then(() => refreshHistoricalBaseline())
      .catch(() => {
        // Backend may be offline; monitoring stays uninterrupted
      })
  }, [
    consentPreferences.backendUrl,
    consentPreferences.historyEnabled,
    latestSessionSummary,
    refreshHistoricalBaseline
  ])

  // Trigger automatic post-session explanation only when explicitly consented and live measurements are valid
  useEffect(() => {
    if (!latestSessionSummary) {
      lastExplainedSessionIdRef.current = null
      return
    }
    if (
      !consentPreferences.autoExplainEnabled ||
      !consentPreferences.aiSharingConsented ||
      !latestSessionSummary.has_valid_measurements ||
      lastExplainedSessionIdRef.current === latestSessionSummary.session_id
    ) {
      return
    }

    lastExplainedSessionIdRef.current = latestSessionSummary.session_id
    let active = true
    void Promise.resolve().then(async () => {
      if (!active) return
      setExplanationLoading(true)
      setExplanationError('')
      try {
        const result = await explainCompletedSession({
          baseUrl: consentPreferences.backendUrl,
          aiSharingConsented: consentPreferences.aiSharingConsented,
          preferredLanguage: consentPreferences.preferredLanguage,
          sessionSummary: latestSessionSummary
        })
        if (active) {
          setSessionExplanation(result)
        }
      } catch (caughtError) {
        if (active) {
          setExplanationError(
            caughtError instanceof Error ? caughtError.message : 'Health AI backend unavailable.'
          )
        }
      } finally {
        if (active) {
          setExplanationLoading(false)
        }
      }
    })

    return () => {
      active = false
    }
  }, [
    consentPreferences.aiSharingConsented,
    consentPreferences.autoExplainEnabled,
    consentPreferences.backendUrl,
    consentPreferences.preferredLanguage,
    latestSessionSummary
  ])

  const handleUpdateConsentPreferences = (next: ConsentPreferences): void => {
    setConsentPreferences(next)
    try {
      window.localStorage.setItem(CONSENT_STORAGE_KEY, JSON.stringify(next))
    } catch {
      // Ignore storage failure
    }
    void syncBackendSettings({
      baseUrl: next.backendUrl,
      historyEnabled: next.historyEnabled,
      aiSharingConsented: next.aiSharingConsented,
      autoExplainEnabled: next.autoExplainEnabled,
      preferredLanguage: next.preferredLanguage,
      reminderEnabled: reminderStatus?.settings.enabled ?? true,
      reminderTime: reminderStatus?.settings.time ?? '13:00'
    }).catch(() => {
      // Backend may be offline; desktop preferences stay intact locally
    })
  }

  const remindersBridge =
    typeof window !== 'undefined' && window.api?.reminders ? window.api.reminders : null

  useEffect(() => {
    if (!remindersBridge) return

    let active = true
    void remindersBridge
      .getStatus()
      .then((initialStatus) => {
        if (active) {
          setReminderStatus(initialStatus)
        }
      })
      .catch(() => {})

    const unsubscribeStatus = remindersBridge.onStatusChanged((nextStatus) => {
      setReminderStatus(nextStatus)
    })

    const unsubscribeOpen = remindersBridge.onOpenCheckIn(() => {
      // Navigate to safety check-in without starting the camera automatically
      setActivePage('Sentinel Safety')
    })

    return () => {
      active = false
      unsubscribeStatus()
      unsubscribeOpen()
    }
  }, [remindersBridge])

  useEffect(() => {
    if (!focusActive) return

    const timer = window.setInterval(() => {
      setElapsedSeconds((seconds) => seconds + 1)
    }, 1000)

    return () => window.clearInterval(timer)
  }, [focusActive])

  const formatTime = (seconds: number): string => {
    const minutes = Math.floor(seconds / 60)
    const remainingSeconds = seconds % 60

    return `${String(minutes).padStart(2, '0')}:${String(remainingSeconds).padStart(2, '0')}`
  }

  const navigation: { name: Page; icon: string }[] = [
    { name: 'Overview', icon: '◫' },
    { name: 'FocusSense', icon: '◎' },
    { name: 'Sentinel Safety', icon: '⬡' },
    { name: 'Signal Monitor', icon: '⌁' },
    { name: 'Health AI', icon: '✦' },
    { name: 'Reminders', icon: '◷' },
    { name: 'Privacy Centre', icon: '◇' }
  ]

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="brand">
          <div className="brand-icon">F</div>
          <div>
            <h1>FocusTellisense AI</h1>
            <span>INTELLIGENCE FOR EVERYDAY LIFE</span>
          </div>
        </div>

        <div className="nav-label">WORKSPACE</div>

        <nav>
          {navigation.map((item) => (
            <button
              key={item.name}
              className={`nav-item ${activePage === item.name ? 'active' : ''}`}
              onClick={() => setActivePage(item.name)}
            >
              <span className="nav-icon">{item.icon}</span>
              {item.name}
            </button>
          ))}
        </nav>

        <div className="sidebar-bottom">
          <div className="connection-card">
            <span className={`status-dot ${isMonitoring || isSimulating ? 'online' : 'offline'}`} />
            <div>
              <strong>SmartSpectra</strong>
              <small>
                {isMonitoring ? 'Monitoring' : isSimulating ? 'Simulation' : 'Not connected'}
              </small>
            </div>
          </div>
          <p>FOCUSTELLISENSE AI · PREVIEW</p>
        </div>
      </aside>

      <main className="main-content">
        <header className="topbar">
          <div>
            <span className="breadcrumb">Workspace / </span>
            <strong>{activePage}</strong>
          </div>
          <div className="topbar-right">
            <span className="privacy-indicator">
              <span
                className={`status-dot ${isMonitoring || isSimulating ? 'online' : 'offline'}`}
              />
              {isMonitoring
                ? 'Camera & Sensing Active'
                : isSimulating
                  ? 'Simulation Mode'
                  : 'Privacy controls active'}
            </span>
            <div className="avatar">FT</div>
          </div>
        </header>

        <div className="page-content">
          <section className="welcome-section">
            <div>
              <span className="eyebrow">FOCUSTELLISENSE AI · YOUR PERSONAL AWARENESS PLATFORM</span>
              <h2>{activePage === 'Overview' ? 'Stay aware. Stay in control.' : activePage}</h2>
              <p>Intelligent awareness for everyday living. Assistance when it matters most.</p>
            </div>
            <div className="date-chip">● YOUR PRIVATE WORKSPACE</div>
          </section>

          {reminderStatus?.activePrompt && (
            <div className="reminder-active-banner" role="status">
              <div>
                <strong>Daily Wellbeing Check-in</strong>
                <span>
                  It&apos;s time for your scheduled {reminderStatus.settings.time} check-in. Camera
                  monitoring stays off unless you start it.
                </span>
              </div>
              <div className="reminder-banner-actions">
                <button
                  type="button"
                  className="primary-button"
                  onClick={() => {
                    setActivePage('Sentinel Safety')
                    if (remindersBridge) {
                      void remindersBridge.dismiss().then(setReminderStatus)
                    }
                  }}
                >
                  Open check-in
                </button>
                <button
                  type="button"
                  className="secondary-button"
                  onClick={() => {
                    if (remindersBridge) {
                      void remindersBridge.snooze().then(setReminderStatus)
                    }
                  }}
                >
                  Snooze 15 min
                </button>
                <button
                  type="button"
                  className="secondary-button"
                  onClick={() => {
                    if (remindersBridge) {
                      void remindersBridge.dismiss().then(setReminderStatus)
                    }
                  }}
                >
                  Dismiss
                </button>
              </div>
            </div>
          )}

          {activePage === 'Overview' && (
            <>
              <section className="hero-card">
                <div className="hero-copy">
                  <span className="hero-tag">FOCUSSENSE MODULE</span>
                  <h3>Make room for your best work.</h3>
                  <p>Start a focus session and create space for intentional, uninterrupted work.</p>
                  <button className="primary-button" onClick={() => setActivePage('FocusSense')}>
                    Open FocusSense <span>→</span>
                  </button>
                </div>
                <div className="hero-orbit">
                  <div className="orbit orbit-one" />
                  <div className="orbit orbit-two" />
                  <div className="orbit-core">FT</div>
                  <span className="orbit-label">AWARENESS</span>
                </div>
              </section>

              <div className="section-heading">
                <div>
                  <h3>Your workspace</h3>
                  <p>Tools for focus, awareness and personal safety.</p>
                </div>
              </div>

              <section className="feature-grid">
                <article className="feature-card">
                  <div className="feature-icon purple">◎</div>
                  <span className="card-label">01 / PRODUCTIVITY</span>
                  <h3>FocusSense</h3>
                  <p>Build focus sessions and make time for restorative breaks.</p>
                  <button onClick={() => setActivePage('FocusSense')}>Explore module →</button>
                </article>

                <article className="feature-card">
                  <div className="feature-icon green">⬡</div>
                  <span className="card-label">02 / PERSONAL SAFETY</span>
                  <h3>Sentinel Safety</h3>
                  <p>Manage personal check-ins and manual emergency actions.</p>
                  <button onClick={() => setActivePage('Sentinel Safety')}>Explore module →</button>
                </article>

                <article className="feature-card">
                  <div className="feature-icon blue">⌁</div>
                  <span className="card-label">03 / SIGNALS</span>
                  <h3>Signal Monitor</h3>
                  <p>See the connection status of your Presage signal source.</p>
                  <button onClick={() => setActivePage('Signal Monitor')}>Explore module →</button>
                </article>
              </section>

              <section className="bottom-grid">
                <article className="info-card">
                  <span className="card-label">CONNECTION STATUS</span>
                  <h3>
                    <span
                      className={`status-dot ${isMonitoring || isSimulating ? 'online' : 'offline'}`}
                    />{' '}
                    SmartSpectra SDK
                  </h3>
                  <p>
                    {isMonitoring
                      ? 'Connected and actively monitoring physiological signals.'
                      : isSimulating
                        ? 'Development simulation mode active (synthetic values).'
                        : 'Waiting for SDK configuration and user permission.'}
                  </p>
                </article>
                <article className="info-card">
                  <span className="card-label">YOUR PRIVACY</span>
                  <h3>You&apos;re in control.</h3>
                  <p>Camera access and signal processing require your explicit consent.</p>
                  <button onClick={() => setActivePage('Privacy Centre')}>
                    Privacy settings →
                  </button>
                </article>
              </section>
            </>
          )}

          {activePage === 'FocusSense' && (
            <section className="module-layout">
              <article className="focus-card">
                <span className="eyebrow">FOCUS SESSION</span>
                <h3>Your time, intentionally spent.</h3>
                <p>Work at your own pace. Take a break whenever you need one.</p>
                <div className="timer">{formatTime(elapsedSeconds)}</div>
                <span className="timer-caption">
                  {focusActive ? 'SESSION IN PROGRESS' : 'SESSION PAUSED'}
                </span>
                <div className="timer-actions">
                  <button className="primary-button" onClick={() => setFocusActive(!focusActive)}>
                    {focusActive ? 'Pause session' : 'Start session'}
                  </button>
                  <button
                    className="secondary-button"
                    onClick={() => {
                      setFocusActive(false)
                      setElapsedSeconds(0)
                    }}
                  >
                    Reset
                  </button>
                </div>
              </article>
              <article className="info-card">
                <span className="card-label">SIGNAL AWARENESS</span>
                <h3>SmartSpectra connection</h3>
                {isMonitoring || isSimulating ? (
                  <>
                    <p style={{ marginTop: '8px', lineHeight: '1.6' }}>
                      Active sensing:{' '}
                      <strong>
                        {readings.pulseRate?.value != null
                          ? `${readings.pulseRate.value.toFixed(0)} bpm pulse`
                          : 'Acquiring pulse...'}
                      </strong>{' '}
                      ·{' '}
                      <strong>
                        {readings.breathingRate?.value != null
                          ? `${readings.breathingRate.value.toFixed(0)} br/min breathing`
                          : 'Acquiring breathing...'}
                      </strong>{' '}
                      ·{' '}
                      <strong>
                        {readings.hrv?.value != null
                          ? `${readings.hrv.value.toFixed(0)} ms HRV`
                          : 'Calibrating HRV...'}
                      </strong>
                    </p>
                    <span
                      className="status-pill"
                      style={{
                        backgroundColor: 'rgba(34, 197, 94, 0.15)',
                        color: '#15803d',
                        display: 'inline-block',
                        marginTop: '12px'
                      }}
                    >
                      {isSimulating ? '● Simulation Connected' : '● Live Sensing Active'}
                    </span>
                  </>
                ) : (
                  <>
                    <p>Not connected. No physiological signals are currently being monitored.</p>
                    <span className="status-pill">Awaiting session</span>
                  </>
                )}
              </article>
            </section>
          )}

          {activePage === 'Sentinel Safety' && <SafetyCentre />}

          {activePage === 'Signal Monitor' && (
            <>
              <SignalMonitor
                historicalBaseline={consentPreferences.historyEnabled ? historicalBaseline : null}
              />
              <div style={{ marginTop: '18px' }}>
                <SessionReview
                  sessionSummary={latestSessionSummary}
                  explanation={
                    latestSessionSummary &&
                    sessionExplanation?.session_id === latestSessionSummary.session_id
                      ? sessionExplanation
                      : null
                  }
                  isLoading={explanationLoading}
                  error={explanationError}
                  aiSharingConsented={consentPreferences.aiSharingConsented}
                  onRequestExplanation={() => void requestSessionExplanation()}
                  onOpenPrivacy={() => setActivePage('Privacy Centre')}
                  onOpenHealthAssistant={() => setActivePage('Health AI')}
                />
              </div>
            </>
          )}

          {activePage === 'Health AI' && (
            <HealthAssistant
              backendUrl={consentPreferences.backendUrl}
              aiSharingConsented={consentPreferences.aiSharingConsented}
              preferredLanguage={consentPreferences.preferredLanguage}
              latestSessionSummary={latestSessionSummary}
              pendingAutoSessionId={
                latestSessionSummary &&
                consentPreferences.aiSharingConsented &&
                hasLiveCapturedReadings(latestSessionSummary) &&
                lastAutoChattedSessionId !== latestSessionSummary.session_id
                  ? latestSessionSummary.session_id
                  : null
              }
              onMarkAutoSessionStarted={(sessionId) => setLastAutoChattedSessionId(sessionId)}
              onEnableAiSharing={() =>
                handleUpdateConsentPreferences({
                  ...consentPreferences,
                  aiSharingConsented: true
                })
              }
              onChangeLanguage={(lang) =>
                handleUpdateConsentPreferences({ ...consentPreferences, preferredLanguage: lang })
              }
              onOpenPrivacy={() => setActivePage('Privacy Centre')}
            />
          )}

          {activePage === 'Reminders' && (
            <ReminderSettings
              reminderStatus={reminderStatus}
              bridgeAvailable={Boolean(remindersBridge)}
              onUpdateSettings={async (payload) => {
                if (!remindersBridge) return
                const updated = await remindersBridge.updateSettings(payload)
                setReminderStatus(updated)
              }}
              onSnooze={async () => {
                if (!remindersBridge) return
                const updated = await remindersBridge.snooze()
                setReminderStatus(updated)
              }}
              onDismiss={async () => {
                if (!remindersBridge) return
                const updated = await remindersBridge.dismiss()
                setReminderStatus(updated)
              }}
              onSendTest={async () => {
                if (!remindersBridge) return false
                return remindersBridge.sendTestNotification()
              }}
            />
          )}

          {activePage === 'Privacy Centre' && (
            <>
              <section className="privacy-grid">
                <article className="info-card">
                  <span className="feature-icon green">◇</span>
                  <h3>Camera permission</h3>
                  <p>
                    Camera access will only be requested when a feature requires it and after the
                    user gives consent.
                  </p>
                  <span
                    className="status-pill"
                    style={
                      mediaStream
                        ? { backgroundColor: 'rgba(34, 197, 94, 0.15)', color: '#15803d' }
                        : undefined
                    }
                  >
                    {mediaStream ? '● Camera Active' : 'Not active'}
                  </span>
                </article>
                <article className="info-card">
                  <span className="feature-icon blue">⌁</span>
                  <h3>Signal processing</h3>
                  <p>
                    The SDK integration processes facial micro-movements locally. Vitals are held in
                    temporary memory only.
                  </p>
                  <span
                    className="status-pill"
                    style={
                      isMonitoring || isSimulating
                        ? { backgroundColor: 'rgba(34, 197, 94, 0.15)', color: '#15803d' }
                        : undefined
                    }
                  >
                    {isMonitoring
                      ? '● Live Processing Active'
                      : isSimulating
                        ? '● Simulation Active'
                        : 'Not active'}
                  </span>
                </article>
                <article className="info-card">
                  <span className="feature-icon purple">◇</span>
                  <h3>Your control</h3>
                  <p>You decide when to enable sensing features and when to stop a session.</p>
                  <span className="status-pill">Full user control</span>
                </article>
              </section>
              <div style={{ marginTop: '18px' }}>
                <ConsentSettings
                  preferences={consentPreferences}
                  onChangePreferences={handleUpdateConsentPreferences}
                />
              </div>
              <div style={{ marginTop: '18px' }}>
                <MeasurementHistory
                  backendUrl={consentPreferences.backendUrl}
                  historyEnabled={consentPreferences.historyEnabled}
                  onOpenPrivacy={() => setActivePage('Privacy Centre')}
                />
              </div>
            </>
          )}

          <footer className="footer">
            <span>FOCUSTELLISENSE AI</span>
            <span>Awareness without intrusion.</span>
          </footer>
        </div>
      </main>
    </div>
  )
}

function App(): React.JSX.Element {
  return (
    <MonitoringProvider>
      <AppContent />
    </MonitoringProvider>
  )
}

export default App

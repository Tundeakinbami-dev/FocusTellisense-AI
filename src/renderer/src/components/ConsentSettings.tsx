import React from 'react'
import { ConsentPreferences, PreferredLanguage } from '../types/settings'

interface ConsentSettingsProps {
  preferences: ConsentPreferences
  onChangePreferences: (next: ConsentPreferences) => void
}

const LANGUAGE_OPTIONS: { value: PreferredLanguage; label: string }[] = [
  { value: 'english', label: 'English' },
  { value: 'pidgin', label: 'Nigerian Pidgin' },
  { value: 'yoruba', label: 'Yorùbá' },
  { value: 'hausa', label: 'Hausa' },
  { value: 'igbo', label: 'Igbo' },
  { value: 'french', label: 'Français (French)' }
]

function ConsentSettings({
  preferences,
  onChangePreferences
}: ConsentSettingsProps): React.JSX.Element {
  return (
    <article className="info-card consent-settings-card">
      <span className="card-label">SEPARATE BIOMETRIC &amp; AI CONSENTS</span>
      <h3>Granular permission controls</h3>
      <p style={{ marginBottom: '14px' }}>
        Saving measurement history and sharing validated summaries with the Health AI service are
        independent choices. Both default to off.
      </p>

      <div className="consent-toggle-list">
        <label className="consent-toggle-row">
          <div>
            <strong>External Health AI Explanations</strong>
            <small>
              Permit validated session summaries (no raw video) to be sent to the Health AI backend
              for explanations.
            </small>
          </div>
          <input
            type="checkbox"
            checked={preferences.aiSharingConsented}
            onChange={(e) =>
              onChangePreferences({
                ...preferences,
                aiSharingConsented: e.target.checked,
                autoExplainEnabled: e.target.checked ? preferences.autoExplainEnabled : false
              })
            }
          />
        </label>

        <label className="consent-toggle-row">
          <div>
            <strong>Automatic Post-Session Explanation</strong>
            <small>
              Automatically request an explanation when a valid live session completes (requires AI
              sharing consent above).
            </small>
          </div>
          <input
            type="checkbox"
            checked={preferences.autoExplainEnabled}
            disabled={!preferences.aiSharingConsented}
            onChange={(e) =>
              onChangePreferences({
                ...preferences,
                autoExplainEnabled: e.target.checked
              })
            }
          />
        </label>

        <label className="consent-toggle-row">
          <div>
            <strong>Opt-in Measurement History</strong>
            <small>
              Allow saving validated session summaries for multi-session review and trends (does not
              grant AI sharing permission).
            </small>
          </div>
          <input
            type="checkbox"
            checked={preferences.historyEnabled}
            onChange={(e) =>
              onChangePreferences({
                ...preferences,
                historyEnabled: e.target.checked
              })
            }
          />
        </label>

        <div className="consent-toggle-row">
          <div>
            <strong>Preferred Explanation Language</strong>
            <small>Language used by Health AI explanations and conversational answers.</small>
          </div>
          <select
            aria-label="Preferred Explanation Language"
            className="reminder-time-input"
            value={preferences.preferredLanguage}
            onChange={(e) =>
              onChangePreferences({
                ...preferences,
                preferredLanguage: e.target.value as PreferredLanguage
              })
            }
          >
            {LANGUAGE_OPTIONS.map((lang) => (
              <option key={lang.value} value={lang.value}>
                {lang.label}
              </option>
            ))}
          </select>
        </div>
      </div>
    </article>
  )
}

export default ConsentSettings

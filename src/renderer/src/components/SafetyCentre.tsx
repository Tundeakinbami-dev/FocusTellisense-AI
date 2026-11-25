import React, { useState } from 'react'
import { TrustedContact } from '../types/settings'

const CONTACTS_STORAGE_KEY = 'focustellisense.trusted_contacts.v1'

type AssistanceStatus = 'idle' | 'requested' | 'acknowledged'

function loadTrustedContacts(): TrustedContact[] {
  try {
    const raw = window.localStorage.getItem(CONTACTS_STORAGE_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? (parsed as TrustedContact[]) : []
  } catch {
    return []
  }
}

function SafetyCentre(): React.JSX.Element {
  const [checkedInAt, setCheckedInAt] = useState<string | null>(null)
  const [safetyNotice, setSafetyNotice] = useState<string>('')
  const [assistanceStatus, setAssistanceStatus] = useState<AssistanceStatus>('idle')
  const [contacts, setContacts] = useState<TrustedContact[]>(() => loadTrustedContacts())
  const [newName, setNewName] = useState<string>('')
  const [newRelationship, setNewRelationship] = useState<string>('')
  const [newChannel, setNewChannel] = useState<string>('')

  const persistContacts = (next: TrustedContact[]): void => {
    setContacts(next)
    try {
      window.localStorage.setItem(CONTACTS_STORAGE_KEY, JSON.stringify(next))
    } catch {
      // Ignore storage error
    }
  }

  const handleAddContact = (e: React.FormEvent): void => {
    e.preventDefault()
    if (!newName.trim() || !newChannel.trim()) return
    const next: TrustedContact[] = [
      ...contacts,
      {
        id: `${Date.now()}`,
        name: newName.trim(),
        relationship: newRelationship.trim() || 'Trusted contact',
        channel: newChannel.trim()
      }
    ]
    persistContacts(next)
    setNewName('')
    setNewRelationship('')
    setNewChannel('')
    setSafetyNotice('Trusted contact saved locally.')
  }

  const handleRemoveContact = (id: string): void => {
    persistContacts(contacts.filter((c) => c.id !== id))
  }

  const handleManualSos = (): void => {
    setAssistanceStatus('requested')
    if (contacts.length === 0) {
      setSafetyNotice(
        'Manual SOS triggered (no external dispatch configured). Add trusted contacts or call your local emergency number (911 / 999 / 112) directly.'
      )
    } else {
      setSafetyNotice(
        `Assistance workflow active for ${contacts.length} configured contact(s). Please contact emergency services directly if immediate help is required.`
      )
    }
  }

  return (
    <section className="module-layout">
      <article className="focus-card safety-card">
        <span className="eyebrow">PERSONAL SAFETY</span>
        <h3>Your safety, your decisions.</h3>
        <p>
          Use check-ins to confirm that you&apos;re okay. Safety workflows operate independently of
          the Health AI backend and SmartSpectra SDK.
        </p>
        <div className="checkin-status">
          <span className={`status-dot ${checkedInAt ? 'online' : 'offline'}`} />
          {checkedInAt
            ? `Checked in locally at ${checkedInAt}`
            : 'No check-in recorded in this session.'}
        </div>

        <div className="signal-actions">
          <button
            type="button"
            className="primary-button"
            onClick={() => {
              const nowLabel = new Date().toLocaleTimeString([], {
                hour: '2-digit',
                minute: '2-digit'
              })
              setCheckedInAt(nowLabel)
              setAssistanceStatus('idle')
              setSafetyNotice(`Check-in recorded locally at ${nowLabel}.`)
            }}
          >
            I&apos;m okay
          </button>

          <button type="button" className="sos-button" onClick={handleManualSos}>
            SOS · Emergency assistance
          </button>

          {assistanceStatus === 'requested' && (
            <button
              type="button"
              className="secondary-button"
              onClick={() => {
                setAssistanceStatus('acknowledged')
                setSafetyNotice('Assistance request acknowledged and marked under follow-up.')
              }}
            >
              Acknowledge &amp; follow up
            </button>
          )}

          {assistanceStatus !== 'idle' && (
            <button
              type="button"
              className="secondary-button"
              onClick={() => {
                setAssistanceStatus('idle')
                setSafetyNotice('Assistance workflow resolved and returned to standby.')
              }}
            >
              Mark resolved
            </button>
          )}
        </div>

        <div style={{ marginTop: '12px' }}>
          <span
            className="status-pill"
            style={
              assistanceStatus === 'requested'
                ? { backgroundColor: 'rgba(239, 68, 68, 0.14)', color: '#b91c1c' }
                : assistanceStatus === 'acknowledged'
                  ? { backgroundColor: 'rgba(234, 179, 8, 0.18)', color: '#a16207' }
                  : undefined
            }
          >
            Status:{' '}
            {assistanceStatus === 'requested'
              ? 'Assistance Requested'
              : assistanceStatus === 'acknowledged'
                ? 'Acknowledged · Follow-up'
                : 'Standby'}
          </span>
        </div>

        {safetyNotice && <p className="notice">{safetyNotice}</p>}
      </article>

      <article className="info-card">
        <span className="card-label">TRUSTED CONTACTS &amp; INDEPENDENCE</span>
        <h3>You remain in control.</h3>
        <p style={{ marginBottom: '12px' }}>
          FocusTellisense AI does not detect medical emergencies or automatically contact anyone.
          Manage your local trusted contacts below.
        </p>

        <form className="trusted-contact-form" onSubmit={handleAddContact}>
          <input
            type="text"
            placeholder="Contact name"
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            className="health-question-input"
            style={{ minWidth: '120px' }}
          />
          <input
            type="text"
            placeholder="Relationship (e.g. Family)"
            value={newRelationship}
            onChange={(e) => setNewRelationship(e.target.value)}
            className="health-question-input"
            style={{ minWidth: '120px' }}
          />
          <input
            type="text"
            placeholder="Phone or email"
            value={newChannel}
            onChange={(e) => setNewChannel(e.target.value)}
            className="health-question-input"
            style={{ minWidth: '140px' }}
          />
          <button
            type="submit"
            className="secondary-button"
            disabled={!newName.trim() || !newChannel.trim()}
          >
            Add contact
          </button>
        </form>

        {contacts.length === 0 ? (
          <p style={{ marginTop: '12px', fontSize: '13px' }}>No trusted contacts configured yet.</p>
        ) : (
          <div className="history-sessions-list" style={{ marginTop: '12px' }}>
            {contacts.map((contact) => (
              <div key={contact.id} className="history-session-row">
                <div>
                  <strong>{contact.name}</strong>
                  <small>
                    {contact.relationship} · {contact.channel}
                  </small>
                </div>
                <button
                  type="button"
                  className="secondary-button"
                  onClick={() => handleRemoveContact(contact.id)}
                >
                  Remove
                </button>
              </div>
            ))}
          </div>
        )}
      </article>
    </section>
  )
}

export default SafetyCentre

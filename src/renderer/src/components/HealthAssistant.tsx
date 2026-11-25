import React, { useCallback, useEffect, useState } from 'react'
import { ChatMessage, ConversationSummary } from '../types/health'
import { SessionSummary } from '../types/session'
import { PreferredLanguage } from '../types/settings'
import {
  deleteHealthConversation,
  getHealthConversation,
  listHealthConversations,
  sendHealthChatMessage
} from '../services/healthApi'

interface HealthAssistantProps {
  backendUrl: string
  aiSharingConsented: boolean
  preferredLanguage: PreferredLanguage
  latestSessionSummary: SessionSummary | null
  onChangeLanguage: (lang: PreferredLanguage) => void
  onOpenPrivacy: () => void
}

const PRESET_QUESTIONS = [
  'What does my heart rate mean?',
  'Why might my breathing rate have changed?',
  'What is HRV?',
  'Can you explain my latest monitoring session?',
  'How does my current measurement compare with my previous measurements?',
  'What should I discuss with my doctor?'
]

const LANGUAGES: { value: PreferredLanguage; label: string }[] = [
  { value: 'english', label: 'English' },
  { value: 'pidgin', label: 'Pidgin' },
  { value: 'yoruba', label: 'Yorùbá' },
  { value: 'hausa', label: 'Hausa' },
  { value: 'igbo', label: 'Igbo' },
  { value: 'french', label: 'French' }
]

function HealthAssistant({
  backendUrl,
  aiSharingConsented,
  preferredLanguage,
  latestSessionSummary,
  onChangeLanguage,
  onOpenPrivacy
}: HealthAssistantProps): React.JSX.Element {
  const [question, setQuestion] = useState<string>('')
  const [conversations, setConversations] = useState<ConversationSummary[]>([])
  const [activeConversationId, setActiveConversationId] = useState<string | null>(null)
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [latestMeta, setLatestMeta] = useState<{
    limitations: string
    questionsForDoctor: string[]
    disclaimer: string
    modelUsed: string
    urgentWarning?: string | null
  } | null>(null)
  const [isLoading, setIsLoading] = useState<boolean>(false)
  const [error, setError] = useState<string>('')

  const hasConsentedLiveSession = Boolean(
    aiSharingConsented && latestSessionSummary?.has_valid_measurements
  )

  const refreshConversationList = useCallback(async (): Promise<void> => {
    try {
      const list = await listHealthConversations(backendUrl)
      setConversations(list)
    } catch {
      // Backend may be offline; remain resilient
    }
  }, [backendUrl])

  useEffect(() => {
    void Promise.resolve().then(() => refreshConversationList())
  }, [refreshConversationList])

  const handleSelectConversation = async (conversationId: string): Promise<void> => {
    setError('')
    try {
      const detail = await getHealthConversation(backendUrl, conversationId)
      setActiveConversationId(detail.conversation_id)
      setMessages(detail.messages)
    } catch (caughtError) {
      setError(caughtError instanceof Error ? caughtError.message : 'Unable to load conversation.')
    }
  }

  const handleNewConversation = (): void => {
    setActiveConversationId(null)
    setMessages([])
    setLatestMeta(null)
    setError('')
  }

  const handleDeleteConversation = async (conversationId: string): Promise<void> => {
    setError('')
    try {
      await deleteHealthConversation(backendUrl, conversationId)
      if (activeConversationId === conversationId) {
        handleNewConversation()
      }
      await refreshConversationList()
    } catch (caughtError) {
      setError(
        caughtError instanceof Error ? caughtError.message : 'Unable to delete conversation.'
      )
    }
  }

  const submitMessage = async (rawMessage: string): Promise<void> => {
    const trimmed = rawMessage.trim()
    if (trimmed.length < 2 || isLoading) return

    setIsLoading(true)
    setError('')
    try {
      const resp = await sendHealthChatMessage({
        baseUrl: backendUrl,
        message: trimmed,
        conversationId: activeConversationId,
        aiSharingConsented,
        preferredLanguage,
        sessionSummary: latestSessionSummary
      })
      setActiveConversationId(resp.conversation_id)
      setMessages((prev) => [...prev, resp.user_message, resp.assistant_message])
      setLatestMeta({
        limitations: resp.limitations,
        questionsForDoctor: resp.questions_for_doctor,
        disclaimer: resp.disclaimer,
        modelUsed: resp.model_used,
        urgentWarning: resp.urgent_warning
      })
      setQuestion('')
      await refreshConversationList()
    } catch (caughtError) {
      setError(
        caughtError instanceof Error
          ? `${caughtError.message}. Verify the Health AI backend is running at ${backendUrl}.`
          : 'Health AI backend is currently unavailable. Local monitoring continues normally.'
      )
    } finally {
      setIsLoading(false)
    }
  }

  return (
    <section className="health-assistant-layout">
      <article className="focus-card">
        <div className="session-review-header">
          <div>
            <span className="eyebrow">CONVERSATIONAL HEALTH INTELLIGENCE</span>
            <h3>Understand your physiological signals.</h3>
          </div>
          <div className="session-review-actions">
            <select
              aria-label="Assistant Language"
              className="reminder-time-input"
              value={preferredLanguage}
              onChange={(e) => onChangeLanguage(e.target.value as PreferredLanguage)}
            >
              {LANGUAGES.map((lang) => (
                <option key={lang.value} value={lang.value}>
                  {lang.label}
                </option>
              ))}
            </select>
            <button type="button" className="secondary-button" onClick={handleNewConversation}>
              New chat
            </button>
            {activeConversationId && (
              <button
                type="button"
                className="secondary-button"
                onClick={() => void handleDeleteConversation(activeConversationId)}
              >
                Clear chat
              </button>
            )}
          </div>
        </div>

        <p>
          Continue a conversation about pulse, breathing rate, and HRV (RMSSD), or review your
          latest consented monitoring session in your preferred language.
        </p>

        <div className="health-context-banner">
          <span
            className="status-pill"
            style={
              hasConsentedLiveSession
                ? { backgroundColor: 'rgba(34, 197, 94, 0.15)', color: '#15803d' }
                : undefined
            }
          >
            {hasConsentedLiveSession
              ? '● Consented live session context attached'
              : aiSharingConsented
                ? 'General mode · No valid live session captured yet'
                : 'General mode · Biometric AI sharing disabled'}
          </span>
          {!aiSharingConsented && (
            <button type="button" className="secondary-button" onClick={onOpenPrivacy}>
              Review AI Consent
            </button>
          )}
        </div>

        {conversations.length > 0 && (
          <div className="conversation-switcher-row">
            <span className="card-label" style={{ marginRight: '8px' }}>
              SAVED CHATS:
            </span>
            {conversations.slice(0, 5).map((conv) => (
              <button
                key={conv.conversation_id}
                type="button"
                className={`preset-question-chip ${
                  activeConversationId === conv.conversation_id ? 'is-selected-chip' : ''
                }`}
                onClick={() => void handleSelectConversation(conv.conversation_id)}
              >
                {conv.title} ({conv.message_count})
              </button>
            ))}
          </div>
        )}

        <div className="preset-questions-grid">
          {PRESET_QUESTIONS.map((preset) => (
            <button
              key={preset}
              type="button"
              className="preset-question-chip"
              disabled={isLoading}
              onClick={() => void submitMessage(preset)}
            >
              {preset}
            </button>
          ))}
        </div>

        <form
          className="health-ask-form"
          onSubmit={(e) => {
            e.preventDefault()
            void submitMessage(question)
          }}
        >
          <input
            type="text"
            className="health-question-input"
            placeholder="Ask a follow-up question about your measurements or wellbeing..."
            value={question}
            disabled={isLoading}
            onChange={(e) => setQuestion(e.target.value)}
            aria-label="Ask a health question"
          />
          <button
            type="submit"
            className="primary-button"
            disabled={isLoading || question.trim().length < 2}
          >
            {isLoading ? 'Generating...' : 'Send'}
          </button>
        </form>

        {error && (
          <p className="signal-error" role="alert">
            {error}
          </p>
        )}
      </article>

      {latestMeta?.urgentWarning && (
        <div className="urgent-triage-banner" role="alert">
          <strong>Urgent Symptom Safety Guidance</strong>
          <p>{latestMeta.urgentWarning}</p>
        </div>
      )}

      <div className="health-answers-feed">
        {messages.length === 0 ? (
          <article className="info-card">
            <span className="card-label">GUIDANCE &amp; BOUNDARIES</span>
            <h3>Informational support, not diagnosis.</h3>
            <p>
              Select a suggested prompt or start a conversation above. FocusTellisense Health AI
              retains active thread context, uses WHO/NHS/AHA reference materials, and never invents
              missing measurements or claims optical sensing establishes medical safety.
            </p>
          </article>
        ) : (
          <article className="info-card health-answer-card">
            <div className="answer-question-header">
              <span className="card-label">CONVERSATION THREAD</span>
              {latestMeta && <span className="status-pill">{latestMeta.modelUsed}</span>}
            </div>

            <div className="chat-thread-list">
              {messages.map((msg) => (
                <div key={msg.message_id} className={`chat-bubble chat-role-${msg.role}`}>
                  <span className="chat-role-tag">
                    {msg.role === 'user' ? 'You' : 'FocusTellisense Health AI'}
                  </span>
                  {msg.urgent_warning && (
                    <div className="urgent-triage-banner" style={{ marginBottom: '8px' }}>
                      {msg.urgent_warning}
                    </div>
                  )}
                  <p className="answer-main-text" style={{ marginBottom: 0 }}>
                    {msg.content}
                  </p>
                  {msg.used_measurements.length > 0 && (
                    <div className="session-metrics-chips" style={{ marginTop: '8px' }}>
                      {msg.used_measurements.map((m) => (
                        <div
                          key={m.measurement_type}
                          className="metric-summary-chip validity-valid"
                        >
                          <span className="chip-type">{m.measurement_type.replace('_', ' ')}</span>
                          <strong>
                            {m.value?.toFixed(1)} {m.unit}
                          </strong>
                        </div>
                      ))}
                    </div>
                  )}
                  {msg.references.length > 0 && (
                    <div className="references-row" style={{ marginTop: '8px' }}>
                      {msg.references.map((ref) => (
                        <div key={ref.topic_id} className="reference-tag">
                          <strong>{ref.title}</strong>
                          <small>{ref.source_note}</small>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              ))}
            </div>

            {latestMeta && (
              <div className="explanation-body">
                <div className="explanation-block">
                  <span className="card-label">MEASUREMENT LIMITATIONS</span>
                  <p>{latestMeta.limitations}</p>
                </div>
                {latestMeta.questionsForDoctor.length > 0 && (
                  <div className="explanation-block">
                    <span className="card-label">QUESTIONS FOR YOUR DOCTOR</span>
                    <ul className="doctor-questions-list">
                      {latestMeta.questionsForDoctor.map((q) => (
                        <li key={q}>{q}</li>
                      ))}
                    </ul>
                  </div>
                )}
                <p className="health-disclaimer-note">{latestMeta.disclaimer}</p>
              </div>
            )}
          </article>
        )}
      </div>
    </section>
  )
}

export default HealthAssistant

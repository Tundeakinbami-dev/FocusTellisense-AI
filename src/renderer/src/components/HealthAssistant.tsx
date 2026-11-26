import React, { useCallback, useEffect, useRef, useState } from 'react'
import { ChatMessage, ConversationSummary } from '../types/health'
import { SessionSummary } from '../types/session'
import { PreferredLanguage } from '../types/settings'
import {
  deleteHealthConversation,
  getHealthConversation,
  hasLiveCapturedReadings,
  listHealthConversations,
  sendHealthChatMessage
} from '../services/healthApi'

interface HealthAssistantProps {
  backendUrl: string
  aiSharingConsented: boolean
  preferredLanguage: PreferredLanguage
  latestSessionSummary: SessionSummary | null
  pendingAutoSessionId: string | null
  onMarkAutoSessionStarted: (sessionId: string) => void
  onEnableAiSharing: () => void
  onChangeLanguage: (lang: PreferredLanguage) => void
  onOpenPrivacy: () => void
}

/** Suggested questions shown below the input as lightweight shortcuts. */
const SUGGESTED_QUESTIONS = [
  'Explain my latest session across cardiovascular, respiratory, HRV, and signal quality.',
  'What is HRV (RMSSD) and why might it be unavailable or changing?',
  'How do my heart rate, breathing rate, and HRV relate?',
  'What does my pulse signal quality and trend analysis mean?',
  'What can FocusTellisense AI NOT measure with a smartphone camera?',
  'Is my reading okay, or should I go for a check-up?'
]

const LANGUAGES: { value: PreferredLanguage; label: string }[] = [
  { value: 'english', label: 'English' },
  { value: 'pidgin', label: 'Pidgin' },
  { value: 'yoruba', label: 'Yorùbá' },
  { value: 'hausa', label: 'Hausa' },
  { value: 'igbo', label: 'Igbo' },
  { value: 'french', label: 'French' }
]

/** Auto-resize a textarea to its content height (up to maxRows). */
function autoResizeTextarea(el: HTMLTextAreaElement, maxRows = 6): void {
  el.style.height = 'auto'
  const lineHeight = parseInt(getComputedStyle(el).lineHeight || '22', 10)
  const maxHeight = lineHeight * maxRows + 20
  el.style.height = `${Math.min(el.scrollHeight, maxHeight)}px`
}

function HealthAssistant({
  backendUrl,
  aiSharingConsented,
  preferredLanguage,
  latestSessionSummary,
  pendingAutoSessionId,
  onMarkAutoSessionStarted,
  onEnableAiSharing,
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

  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const chatEndRef = useRef<HTMLDivElement>(null)

  const hasVerifiedLiveSession = Boolean(
    aiSharingConsented && latestSessionSummary?.has_valid_measurements
  )
  const hasPreliminaryLiveSession = Boolean(
    aiSharingConsented &&
    !latestSessionSummary?.has_valid_measurements &&
    hasLiveCapturedReadings(latestSessionSummary)
  )
  const hasCapturedSessionPendingConsent = Boolean(
    !aiSharingConsented && hasLiveCapturedReadings(latestSessionSummary)
  )

  /** Scroll the chat feed to the bottom whenever messages change. */
  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [messages, isLoading])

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
      setLatestMeta(null)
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

  const submitMessage = useCallback(
    async (rawMessage: string, forceNewConversation = false): Promise<void> => {
      const trimmed = rawMessage.trim()
      if (trimmed.length < 2 || isLoading) return

      setIsLoading(true)
      setError('')

      // Optimistically show the user message immediately so the chat feels instant
      const optimisticUser: ChatMessage = {
        message_id: `optimistic-${Date.now()}`,
        conversation_id: activeConversationId ?? '',
        role: 'user',
        content: trimmed,
        used_measurements: [],
        references: [],
        urgent_warning: null,
        created_at: new Date().toISOString()
      }
      setMessages((prev) => (forceNewConversation ? [optimisticUser] : [...prev, optimisticUser]))
      setQuestion('')
      if (textareaRef.current) {
        textareaRef.current.style.height = 'auto'
      }

      try {
        const resp = await sendHealthChatMessage({
          baseUrl: backendUrl,
          message: trimmed,
          conversationId: forceNewConversation ? null : activeConversationId,
          aiSharingConsented,
          preferredLanguage,
          sessionSummary: latestSessionSummary
        })
        setActiveConversationId(resp.conversation_id)
        // Replace optimistic placeholder with server-confirmed messages
        setMessages((prev) => {
          const withoutOptimistic = prev.filter((m) => m.message_id !== optimisticUser.message_id)
          return [...withoutOptimistic, resp.user_message, resp.assistant_message]
        })
        setLatestMeta({
          limitations: resp.limitations,
          questionsForDoctor: resp.questions_for_doctor,
          disclaimer: resp.disclaimer,
          modelUsed: resp.model_used,
          urgentWarning: resp.urgent_warning
        })
        await refreshConversationList()
      } catch (caughtError) {
        // Remove the optimistic message so the user sees the error state clearly
        setMessages((prev) => prev.filter((m) => m.message_id !== optimisticUser.message_id))
        setError(
          caughtError instanceof Error
            ? `${caughtError.message}. Verify the Health AI backend is running at ${backendUrl}.`
            : 'Health AI backend is currently unavailable. Local monitoring continues normally.'
        )
      } finally {
        setIsLoading(false)
      }
    },
    [
      activeConversationId,
      aiSharingConsented,
      backendUrl,
      isLoading,
      latestSessionSummary,
      preferredLanguage,
      refreshConversationList
    ]
  )

  /** Auto-explain a completed session when the user opens Health AI. */
  useEffect(() => {
    if (
      !pendingAutoSessionId ||
      !aiSharingConsented ||
      !hasLiveCapturedReadings(latestSessionSummary) ||
      isLoading
    ) {
      return
    }

    onMarkAutoSessionStarted(pendingAutoSessionId)
    void Promise.resolve().then(() =>
      submitMessage(
        'Please explain my completed monitoring session measurements, what they indicate, any signal-quality caveats, and what next steps or check-up guidance I should consider.',
        true
      )
    )
  }, [
    aiSharingConsented,
    isLoading,
    latestSessionSummary,
    onMarkAutoSessionStarted,
    pendingAutoSessionId,
    submitMessage
  ])

  const handleTextareaChange = (e: React.ChangeEvent<HTMLTextAreaElement>): void => {
    setQuestion(e.target.value)
    autoResizeTextarea(e.target)
  }

  const handleTextareaKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>): void => {
    // Enter sends; Shift+Enter inserts newline
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      void submitMessage(question)
    }
  }

  const sessionContextStyle = hasVerifiedLiveSession
    ? { backgroundColor: 'rgba(34, 197, 94, 0.15)', color: '#15803d' }
    : hasPreliminaryLiveSession
      ? { backgroundColor: 'rgba(234, 179, 8, 0.16)', color: '#a16207' }
      : undefined

  const sessionContextLabel = hasVerifiedLiveSession
    ? '● Consented live session context attached'
    : hasPreliminaryLiveSession
      ? '● Preliminary live readings attached (calibrating confidence)'
      : aiSharingConsented
        ? 'General mode · No live session captured yet'
        : 'General mode · Biometric AI sharing disabled'

  return (
    <section className="health-assistant-layout">
      {/* ── Header card: title + controls + context banner ── */}
      <article className="focus-card health-chat-header-card">
        <div className="session-review-header">
          <div>
            <span className="eyebrow">CONVERSATIONAL HEALTH AI</span>
            <h3>Ask anything about your physiological signals.</h3>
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

        {/* Live session context pill + consent actions */}
        <div className="health-context-banner">
          <span className="status-pill" style={sessionContextStyle}>
            {sessionContextLabel}
          </span>
          {latestMeta && (
            <span
              className="status-pill"
              style={
                latestMeta.modelUsed === 'curated-rag-fallback'
                  ? {
                      backgroundColor: 'rgba(234, 179, 8, 0.16)',
                      color: '#a16207',
                      fontSize: '11px'
                    }
                  : {
                      backgroundColor: 'rgba(14, 116, 144, 0.12)',
                      color: '#0e7490',
                      fontSize: '11px'
                    }
              }
            >
              {latestMeta.modelUsed === 'curated-rag-fallback'
                ? 'Curated offline fallback · Verify Gemini key or internet'
                : `via ${latestMeta.modelUsed}`}
            </span>
          )}
          {!aiSharingConsented && (
            <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
              {hasCapturedSessionPendingConsent && (
                <button type="button" className="primary-button" onClick={onEnableAiSharing}>
                  Allow AI Sharing &amp; Explain Session
                </button>
              )}
              <button type="button" className="secondary-button" onClick={onOpenPrivacy}>
                Review AI Consent
              </button>
            </div>
          )}
        </div>

        {/* Saved conversations switcher */}
        {conversations.length > 0 && (
          <div className="conversation-switcher-row">
            <span className="card-label" style={{ marginRight: '8px' }}>
              SAVED:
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
      </article>

      {/* ── Urgent safety banner ── */}
      {latestMeta?.urgentWarning && (
        <div className="urgent-triage-banner" role="alert">
          <strong>⚠ Urgent Symptom Safety Guidance</strong>
          <p>{latestMeta.urgentWarning}</p>
        </div>
      )}

      {/* ── Main chat pane: feed + compose ── */}
      <article className="focus-card health-chat-pane">
        {/* Scrollable conversation feed */}
        <div className="chat-feed-scroll" aria-live="polite" aria-label="Conversation">
          {messages.length === 0 && !isLoading ? (
            <div className="chat-empty-state">
              <span className="chat-empty-icon">💬</span>
              <p className="chat-empty-title">Start a conversation</p>
              <p className="chat-empty-sub">
                Type a question below or tap a suggestion. FocusTellisense Health AI uses
                WHO&thinsp;/&thinsp;NHS&thinsp;/&thinsp;AHA references and never diagnoses — only
                informs and guides.
              </p>
            </div>
          ) : (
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
                          className={`metric-summary-chip validity-${m.validity}`}
                        >
                          <span className="chip-type">{m.measurement_type.replace('_', ' ')}</span>
                          <strong>
                            {m.value?.toFixed(1)} {m.unit}
                          </strong>
                          <small>
                            {m.validity}
                            {m.signal_quality != null ? ` · ${Math.round(m.signal_quality)}%` : ''}
                          </small>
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

              {/* AI typing / waiting indicator */}
              {isLoading && (
                <div className="chat-bubble chat-role-assistant chat-typing-indicator">
                  <span className="chat-role-tag">FocusTellisense Health AI</span>
                  <span className="typing-dots">
                    <span />
                    <span />
                    <span />
                  </span>
                </div>
              )}
            </div>
          )}
          <div ref={chatEndRef} />
        </div>

        {/* Measurement limitations + doctor questions (shown after first reply) */}
        {latestMeta && (
          <div className="explanation-body chat-meta-footer">
            <div className="explanation-block">
              <span className="card-label">
                {messages.at(-1)?.used_measurements.length
                  ? 'MEASUREMENT LIMITATIONS'
                  : 'GUIDANCE NOTES & LIMITATIONS'}
              </span>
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

        {/* ── Compose area: pinned below the feed ── */}
        <div className="chat-compose-area">
          {error && (
            <p className="signal-error" role="alert" style={{ marginBottom: '8px' }}>
              {error}
            </p>
          )}

          {/* Suggested questions as lightweight chips above the input */}
          <div className="suggested-questions-row">
            <span className="suggested-label">Suggestions:</span>
            {SUGGESTED_QUESTIONS.map((preset) => (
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

          {/* Multi-line free-form input */}
          <form
            className="chat-input-form"
            onSubmit={(e) => {
              e.preventDefault()
              void submitMessage(question)
            }}
          >
            <textarea
              ref={textareaRef}
              className="chat-textarea"
              placeholder="Ask anything about your heart rate, breathing, HRV, or what your readings mean… (Enter to send · Shift+Enter for new line)"
              rows={2}
              value={question}
              disabled={isLoading}
              onChange={handleTextareaChange}
              onKeyDown={handleTextareaKeyDown}
              aria-label="Type your health question"
            />
            <button
              type="submit"
              className="chat-send-button primary-button"
              disabled={isLoading || question.trim().length < 2}
              aria-label="Send message"
            >
              {isLoading ? (
                <span className="send-spinner" />
              ) : (
                <svg
                  width="18"
                  height="18"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <line x1="22" y1="2" x2="11" y2="13" />
                  <polygon points="22 2 15 22 11 13 2 9 22 2" />
                </svg>
              )}
            </button>
          </form>
        </div>
      </article>
    </section>
  )
}

export default HealthAssistant

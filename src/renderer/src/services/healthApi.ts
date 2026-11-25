import type {
  AskHealthQuestionResponse,
  ChatResponse,
  ConversationDetail,
  ConversationSummary,
  ExplainSessionResponse,
  InsightsResponse,
  SavedSessionRecord
} from '../types/health'
import type { SessionSummary } from '../types/session'

const DEFAULT_BASE_URL = 'http://127.0.0.1:8000'

/**
 * Validates backend URL to allow HTTPS endpoints or loopback development servers only.
 */
export function normalizeBackendUrl(rawUrl: string | undefined): string {
  const candidate = (rawUrl || DEFAULT_BASE_URL).trim().replace(/\/+$/, '')
  try {
    const parsed = new URL(candidate)
    const isLoopback = parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost'
    if (parsed.protocol === 'https:' || (parsed.protocol === 'http:' && isLoopback)) {
      return parsed.origin
    }
  } catch {
    // Fall back to safe loopback default
  }
  return DEFAULT_BASE_URL
}

async function requestJson<T>(
  baseUrl: string,
  path: string,
  method: 'GET' | 'POST' | 'PUT' | 'DELETE' = 'GET',
  body?: unknown
): Promise<T> {
  const safeBase = normalizeBackendUrl(baseUrl)

  // Prefer Electron Main Process IPC bridge for authenticated user-isolated calls
  if (typeof window !== 'undefined' && window.api?.health?.request) {
    return window.api.health.request<T>({
      baseUrl: safeBase,
      path,
      method,
      body
    })
  }

  const response = await fetch(`${safeBase}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body !== undefined && method !== 'GET' ? JSON.stringify(body) : undefined
  })

  if (!response.ok) {
    let detail = `Health API error (${response.status})`
    try {
      const errBody = (await response.json()) as { detail?: string }
      if (errBody.detail) {
        detail = errBody.detail
      }
    } catch {
      // Ignore parse error
    }
    throw new Error(detail)
  }

  return (await response.json()) as T
}

export async function checkHealthBackendStatus(baseUrl: string): Promise<boolean> {
  try {
    const res = await requestJson<{ status: string }>(baseUrl, '/healthz', 'GET')
    return res.status === 'ok'
  } catch {
    return false
  }
}

export async function explainCompletedSession(params: {
  baseUrl: string
  aiSharingConsented: boolean
  preferredLanguage?: string
  sessionSummary: SessionSummary
  sessionChangesSummary?: string
}): Promise<ExplainSessionResponse> {
  if (!params.aiSharingConsented) {
    throw new Error('AI data-sharing consent is disabled. Enable consent in Privacy Centre first.')
  }
  if (!params.sessionSummary.has_valid_measurements) {
    throw new Error(
      'Automatic explanations require valid live physiological measurements and cannot run on insufficient or simulated data.'
    )
  }

  return requestJson<ExplainSessionResponse>(params.baseUrl, '/api/v1/health/explain', 'POST', {
    ai_sharing_consented: params.aiSharingConsented,
    preferred_language: params.preferredLanguage ?? 'english',
    session_summary: params.sessionSummary,
    session_changes_summary: params.sessionChangesSummary ?? null
  })
}

export async function askHealthAssistant(params: {
  baseUrl: string
  question: string
  aiSharingConsented: boolean
  preferredLanguage?: string
  sessionSummary: SessionSummary | null
}): Promise<AskHealthQuestionResponse> {
  const consentedSummary =
    params.aiSharingConsented && params.sessionSummary?.has_valid_measurements
      ? params.sessionSummary
      : null

  return requestJson<AskHealthQuestionResponse>(params.baseUrl, '/api/v1/health/ask', 'POST', {
    question: params.question.trim(),
    ai_sharing_consented: Boolean(consentedSummary),
    preferred_language: params.preferredLanguage ?? 'english',
    session_summary: consentedSummary
  })
}

export function hasLiveCapturedReadings(summary: SessionSummary | null | undefined): boolean {
  if (!summary || summary.source !== 'smartspectra_live') {
    return false
  }
  return summary.measurements.some((m) => m.value != null && m.validity !== 'unavailable')
}

export async function sendHealthChatMessage(params: {
  baseUrl: string
  message: string
  conversationId?: string | null
  aiSharingConsented: boolean
  preferredLanguage?: string
  sessionSummary: SessionSummary | null
}): Promise<ChatResponse> {
  const consentedSummary =
    params.aiSharingConsented && hasLiveCapturedReadings(params.sessionSummary)
      ? params.sessionSummary
      : null

  return requestJson<ChatResponse>(params.baseUrl, '/api/v1/health/chat', 'POST', {
    message: params.message.trim(),
    conversation_id: params.conversationId ?? null,
    ai_sharing_consented: Boolean(consentedSummary),
    preferred_language: params.preferredLanguage ?? 'english',
    session_summary: consentedSummary
  })
}

export async function listHealthConversations(baseUrl: string): Promise<ConversationSummary[]> {
  return requestJson<ConversationSummary[]>(baseUrl, '/api/v1/health/conversations', 'GET')
}

export async function getHealthConversation(
  baseUrl: string,
  conversationId: string
): Promise<ConversationDetail> {
  return requestJson<ConversationDetail>(
    baseUrl,
    `/api/v1/health/conversations/${encodeURIComponent(conversationId)}`,
    'GET'
  )
}

export async function deleteHealthConversation(
  baseUrl: string,
  conversationId: string
): Promise<void> {
  await requestJson<{ deleted: boolean }>(
    baseUrl,
    `/api/v1/health/conversations/${encodeURIComponent(conversationId)}`,
    'DELETE'
  )
}

export async function saveAuthorizedSession(params: {
  baseUrl: string
  historyEnabled: boolean
  sessionSummary: SessionSummary
}): Promise<SavedSessionRecord> {
  if (!params.historyEnabled) {
    throw new Error('Measurement history is opt-in and currently disabled.')
  }
  return requestJson<SavedSessionRecord>(params.baseUrl, '/api/v1/sessions', 'POST', {
    session_summary: params.sessionSummary
  })
}

export async function listSavedSessions(baseUrl: string): Promise<SavedSessionRecord[]> {
  return requestJson<SavedSessionRecord[]>(baseUrl, '/api/v1/sessions', 'GET')
}

export async function deleteSavedSession(baseUrl: string, sessionId: string): Promise<void> {
  await requestJson<{ deleted: boolean }>(
    baseUrl,
    `/api/v1/sessions/${encodeURIComponent(sessionId)}`,
    'DELETE'
  )
}

export async function syncBackendSettings(params: {
  baseUrl: string
  historyEnabled: boolean
  aiSharingConsented: boolean
  autoExplainEnabled: boolean
  preferredLanguage?: string
  reminderEnabled: boolean
  reminderTime: string
}): Promise<void> {
  await requestJson(params.baseUrl, '/api/v1/settings', 'PUT', {
    history_enabled: params.historyEnabled,
    ai_sharing_consented: params.aiSharingConsented,
    auto_explain_enabled: params.autoExplainEnabled,
    preferred_language: params.preferredLanguage ?? 'english',
    reminder_enabled: params.reminderEnabled,
    reminder_time: params.reminderTime
  })
}

export async function fetchHealthInsights(baseUrl: string): Promise<InsightsResponse> {
  return requestJson<InsightsResponse>(baseUrl, '/api/v1/health/insights', 'GET')
}

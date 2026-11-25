import type { SessionSummary, ValidatedMeasurement } from './session'

export interface HealthReference {
  topic_id: string
  title: string
  summary: string
  source_note: string
}

export interface ExplainSessionResponse {
  session_id: string
  what_measurements_represent: string
  how_they_relate: string
  session_changes_note: string
  quality_limitations: string
  questions_for_doctor: string[]
  references: HealthReference[]
  disclaimer: string
  preferred_language: string
  model_used: string
}

export interface AskHealthQuestionResponse {
  answer: string
  urgent_warning?: string | null
  used_measurements: ValidatedMeasurement[]
  limitations: string
  questions_for_doctor: string[]
  references: HealthReference[]
  disclaimer: string
  preferred_language: string
  model_used: string
}

export interface ChatMessage {
  message_id: string
  conversation_id: string
  role: 'user' | 'assistant'
  content: string
  created_at: string
  urgent_warning?: string | null
  references: HealthReference[]
  used_measurements: ValidatedMeasurement[]
}

export interface ConversationSummary {
  conversation_id: string
  user_id: string
  title: string
  session_id?: string | null
  created_at: string
  updated_at: string
  message_count: number
}

export interface ConversationDetail extends ConversationSummary {
  messages: ChatMessage[]
}

export interface ChatResponse {
  conversation_id: string
  user_message: ChatMessage
  assistant_message: ChatMessage
  urgent_warning?: string | null
  used_measurements: ValidatedMeasurement[]
  limitations: string
  questions_for_doctor: string[]
  references: HealthReference[]
  disclaimer: string
  preferred_language: string
  model_used: string
}

export interface InsightsResponse {
  status: 'available' | 'insufficient_history' | 'history_disabled'
  session_count: number
  summary: string
  averages: Record<string, number>
  disclaimer: string
}

export interface SavedSessionRecord {
  session_id: string
  started_at: string
  ended_at: string
  duration_seconds: number
  source: string
  has_valid_measurements: boolean
  summary: SessionSummary
  created_at: string
}

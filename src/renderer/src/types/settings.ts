export interface ReminderSettings {
  enabled: boolean
  time: string // 24h local time "HH:MM", default "13:00"
  snoozedUntil: number | null // epoch ms
  lastTriggeredDate: string | null // local YYYY-MM-DD
}

export interface ReminderStatus {
  settings: ReminderSettings
  nextTriggerAt: number | null // epoch ms
  notificationsSupported: boolean
  activePrompt: boolean
  missedToday?: boolean
}

export type PreferredLanguage = 'english' | 'pidgin' | 'yoruba' | 'hausa' | 'igbo' | 'french'

export interface ConsentPreferences {
  aiSharingConsented: boolean
  autoExplainEnabled: boolean
  historyEnabled: boolean
  preferredLanguage: PreferredLanguage
  backendUrl: string
}

export const DEFAULT_CONSENT_PREFERENCES: ConsentPreferences = {
  aiSharingConsented: false,
  autoExplainEnabled: false,
  historyEnabled: false,
  preferredLanguage: 'english',
  backendUrl: 'http://127.0.0.1:8000'
}

export interface TrustedContact {
  id: string
  name: string
  relationship: string
  channel: string
}

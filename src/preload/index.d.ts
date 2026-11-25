import type { ReminderStatus } from '../renderer/src/types/settings'
import type { BackendRuntimeStatus } from '../main/services/backendService'

interface SafeElectronAPI {
  process: {
    versions: {
      node?: string
      chrome?: string
      electron?: string
    }
  }
}

interface RemindersAPI {
  getStatus: () => Promise<ReminderStatus>
  updateSettings: (payload: { enabled?: boolean; time?: string }) => Promise<ReminderStatus>
  snooze: () => Promise<ReminderStatus>
  dismiss: () => Promise<ReminderStatus>
  sendTestNotification: () => Promise<boolean>
  onStatusChanged: (callback: (status: ReminderStatus) => void) => () => void
  onOpenCheckIn: (callback: () => void) => () => void
}

interface HealthBackendAPI {
  getBackendStatus: () => Promise<BackendRuntimeStatus>
  request: <T = unknown>(payload: {
    baseUrl?: string
    path: string
    method?: string
    body?: unknown
  }) => Promise<T>
}

interface FocusSentinelAPI {
  getSmartSpectraApiKey: () => Promise<string>
  reminders: RemindersAPI
  health: HealthBackendAPI
}

declare global {
  interface Window {
    electron?: SafeElectronAPI
    api?: FocusSentinelAPI
    __smartspectraBridge?: unknown
  }
}

export {}

import { Notification } from 'electron'

export interface ReminderNotificationHandlers {
  onClickOpen: () => void
  onSnooze?: () => void
  onClose?: () => void
}

/**
 * Displays a local desktop notification for FocusTellisense AI without activating the camera.
 */
export class NotificationService {
  private activeNotification: Notification | null = null

  public isSupported(): boolean {
    return Notification.isSupported()
  }

  public showDailyReminder(handlers: ReminderNotificationHandlers, isTest = false): boolean {
    if (!this.isSupported()) {
      return false
    }

    if (this.activeNotification) {
      this.activeNotification.close()
      this.activeNotification = null
    }

    const notification = new Notification({
      title: isTest ? 'FocusTellisense AI · Test Reminder' : 'FocusTellisense AI',
      body: isTest
        ? 'Desktop notifications are working. Your camera will never start automatically.'
        : "It's time for your daily wellbeing check-in. Take a moment to monitor your wellbeing and understand how you're feeling.",
      silent: false,
      actions: [{ type: 'button', text: 'Snooze 15 min' }]
    })

    notification.on('click', () => {
      handlers.onClickOpen()
    })

    notification.on('action', (_event, index) => {
      if (index === 0 && handlers.onSnooze) {
        handlers.onSnooze()
      }
    })

    notification.on('close', () => {
      if (this.activeNotification === notification) {
        this.activeNotification = null
      }
      if (handlers.onClose) {
        handlers.onClose()
      }
    })

    this.activeNotification = notification
    notification.show()
    return true
  }

  public clearActive(): void {
    if (this.activeNotification) {
      this.activeNotification.close()
      this.activeNotification = null
    }
  }
}

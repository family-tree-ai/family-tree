export interface NotificationPrefs {
  research_completed: boolean;
  connection_match: boolean;
  backup_reminders: boolean;
}

export const DEFAULT_NOTIFICATION_PREFS: NotificationPrefs = {
  research_completed: true,
  connection_match: true,
  backup_reminders: true,
};

export function normalizeNotificationPrefs(raw?: Partial<NotificationPrefs> | null): NotificationPrefs {
  return {
    research_completed: raw?.research_completed ?? DEFAULT_NOTIFICATION_PREFS.research_completed,
    connection_match: raw?.connection_match ?? DEFAULT_NOTIFICATION_PREFS.connection_match,
    backup_reminders: raw?.backup_reminders ?? DEFAULT_NOTIFICATION_PREFS.backup_reminders,
  };
}

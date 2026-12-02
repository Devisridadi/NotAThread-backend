import type { NotificationsPort } from '../../core/ports/notifications.port';
import type { createNotificationsService } from './notifications.service';

export const createNotificationsPort = (
  service: ReturnType<typeof createNotificationsService>,
): NotificationsPort => ({ queueEmail: service.queueEmail, notify: service.notify });

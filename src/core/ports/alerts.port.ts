/** Where the shop's own alert emails go, and which of them are switched on (admin settings). */
export type AlertKind = 'newOrder' | 'newRequest' | 'contactForm' | 'lowStock' | 'review' | 'system';

export interface AlertsPort {
  /** The address for this alert, or nothing when it is switched off or no address is set. */
  adminEmail(kind: AlertKind): Promise<string | undefined>;
}

import type { Tx } from '../db/database';

export interface ReviewsPort {
  /** Approved reviews the content editor can choose from, and the ones on the landing page now. */
  choices(): Promise<{ choices: { value: string; label: string }[]; landingIds: string[] }>;
  setLandingFeatured(tx: Tx, ids: string[]): Promise<void>;
}

import type { FileRef, IsoDateTime, Uuid } from '../entities';

export interface LinkContent {
  label: string;
  href: string;
}

export interface HeroContent {
  eyebrow: string;
  title: string;
  subtitle: string;
  primaryCta: LinkContent;
  secondaryCta: LinkContent | null;
  image: FileRef | null;
}

/** A transparent cut-out that orbits the landing hero. Matched to a collection by slug. */
export interface HeroCutout {
  collectionSlug: string;
  image: FileRef;
}

export interface LandingHeroContent {
  /** The brand logo. Its alt text is the brand name and opens the page heading. */
  logo: FileRef;
  tagline: string;
  cta: LinkContent;
  scrollCue: LinkContent;
  highlights: string[];
  backdrop: FileRef;
  /** The point of the backdrop that sits behind the logo, as fractions from the top left. */
  backdropFocus: { x: number; y: number };
  cutouts: HeroCutout[];
}

export interface Offer {
  id: Uuid;
  title: string;
  description: string;
  code: string | null;
  endsAt: IsoDateTime | null;
}

export interface ProcessStep {
  title: string;
  body: string;
}

export interface StoryContent {
  eyebrow: string;
  title: string;
  paragraphs: string[];
  highlights: ProcessStep[];
  image: FileRef | null;
}

export interface LandingContent {
  hero: LandingHeroContent;
  offers: Offer[];
  processSteps: ProcessStep[];
  story: StoryContent;
}

/** Edited by the admin in site_settings. A null value means "not configured yet". */
export interface SiteSettings {
  whatsappE164: string | null;
  phoneE164: string | null;
  email: string | null;
  instagramUrl: string | null;
  serviceAreas: string[];
}

export interface FeaturedReview {
  id: Uuid;
  userDisplayName: string;
  productName: string;
  rating: 1 | 2 | 3 | 4 | 5;
  body: string;
}

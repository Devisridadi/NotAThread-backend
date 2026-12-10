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

export interface HeroHighlight {
  icon: 'hand' | 'gem' | 'truck';
  label: string;
}

/** A piece of scenery and where it sits on the backdrop artwork, in artwork pixels (centre and size). */
export interface HeroScenery {
  image: FileRef;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface LandingHeroContent {
  /** The brand logo, used as the page heading. Its alt text is the brand name. */
  logo: FileRef;
  tagline: string;
  cta: LinkContent;
  scrollCue: LinkContent;
  highlights: HeroHighlight[];
  /** Full artwork, 1672 by 941 or the same shape. */
  backdrop: FileRef;
  /** The planet horizon, added on tall screens where the artwork crops it away. */
  horizon: FileRef;
  /** Transparent cut-outs that travel around the heading, in orbit order. */
  orbiters: FileRef[];
  scenery: HeroScenery[];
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

/** The words above a landing section. */
export interface SectionHeading {
  eyebrow: string;
  title: string;
  intro: string | null;
}

export type LandingSectionKey =
  | 'collections'
  | 'featured'
  | 'customise'
  | 'process'
  | 'gallery'
  | 'offers'
  | 'bulk'
  | 'reviews'
  | 'contact';

export interface CustomiseStep {
  /** Short name shown on the step marker. */
  label: string;
  title: string;
  body: string;
  /** Examples of what the customer can say at this step. Information only. */
  examples: string[];
}

export interface CustomiseContent {
  steps: CustomiseStep[];
  cta: LinkContent;
  /** Example work: a portrait and a round crop, in that order. */
  images: FileRef[];
  /** A transparent cut-out floating beside the examples. */
  accent: FileRef;
}

export interface CraftFrame {
  title: string;
  caption: string;
  image: FileRef;
}

export interface StoryContent {
  /** The two lines of the tall heading. */
  headline: [string, string];
  portrait: { src: string; alt: string };
  /** The photographs that spin past; the first six end in a captioned grid. */
  pictures: { src: string; title: string }[];
  eyebrow: string;
  title: string;
  paragraphs: string[];
  pullQuote: string;
  /** The first frame is shown large beside the story. */
  frames: CraftFrame[];
}

/** One way of buying, as a series of steps. */
export interface ProcessPath {
  title: string;
  steps: ProcessStep[];
}

export interface GalleryItem {
  id: Uuid;
  caption: string;
  image: FileRef;
  /** True for a transparent cut-out, which floats on the galaxy artwork. */
  cutout: boolean;
}

export interface BulkContent {
  audiences: string[];
  cta: LinkContent;
}

export interface LandingContent {
  hero: LandingHeroContent;
  /** The galaxy behind every section below the hero, dim enough to read text on. */
  sky: FileRef;
  headings: Record<LandingSectionKey, SectionHeading>;
  customise: CustomiseContent;
  story: StoryContent;
  processPaths: ProcessPath[];
  gallery: GalleryItem[];
  offers: Offer[];
  /** A transparent cut-out beside the first offer. */
  offerAccent: FileRef;
  bulk: BulkContent;
}

/** Social pages beside Instagram, which has its own field. Each is optional and added in Admin, Settings. */
export const SOCIAL_PLATFORMS = {
  youtube: { label: 'YouTube', hosts: ['youtube.com', 'youtu.be'] },
  facebook: { label: 'Facebook', hosts: ['facebook.com', 'fb.com'] },
  pinterest: { label: 'Pinterest', hosts: ['pinterest.com', 'pinterest.co.in', 'pin.it'] },
  x: { label: 'X (Twitter)', hosts: ['x.com', 'twitter.com'] },
  threads: { label: 'Threads', hosts: ['threads.net', 'threads.com'] },
  linkedin: { label: 'LinkedIn', hosts: ['linkedin.com'] },
  snapchat: { label: 'Snapchat', hosts: ['snapchat.com'] },
  telegram: { label: 'Telegram', hosts: ['t.me', 'telegram.me'] },
} as const;
export type SocialPlatform = keyof typeof SOCIAL_PLATFORMS;
export const SOCIAL_PLATFORM_KEYS = Object.keys(SOCIAL_PLATFORMS) as SocialPlatform[];

export interface SocialLink {
  platform: SocialPlatform;
  url: string;
}

/** Edited by the admin in site_settings. A null value means "not configured yet". */
export interface SiteSettings {
  whatsappE164: string | null;
  phoneE164: string | null;
  email: string | null;
  instagramUrl: string | null;
  /** Other social pages, in the order the admin listed them. */
  socialLinks: SocialLink[];
  serviceAreas: string[];
}

export interface FeaturedReview {
  id: Uuid;
  userDisplayName: string;
  productName: string;
  rating: 1 | 2 | 3 | 4 | 5;
  body: string;
  /** A photograph of the reviewed piece, when there is one. */
  image: FileRef | null;
}

/** What the admin edits: page content, business contact details, and the contact form (PRD 5.17, 5.19). */
import { z } from 'zod';
import type { IsoDateTime, Uuid } from '../entities';
import { mobileSchema } from '../identity/schemas';
import { SOCIAL_PLATFORM_KEYS, SOCIAL_PLATFORMS, type LandingSectionKey, type SiteSettings, type SocialPlatform } from './landing';

export const STORY_MIN_PICTURES = 6;
export const STORY_MAX_PICTURES = 12;

/**
 * A picture on a page: an uploaded one (`fileId`), or one that ships with the website (`path`, below its
 * image folder). Reads fill in `url` for uploaded pictures.
 */
export interface PictureRef {
  fileId: Uuid | null;
  path: string | null;
  alt: string;
  /** Shown whole (a piece with a see-through background) instead of cropped. */
  cutout: boolean;
  url?: string | null;
  width?: number | null;
  height?: number | null;
}

const text = (max: number, what = 'This cannot be empty.') => z.string({ error: what }).trim().min(1, what).max(max, `Use at most ${max} characters.`);
const free = (max: number) => z.string().trim().max(max, `Use at most ${max} characters.`).default('');
const ids = (max: number) =>
  z
    .array(z.uuid())
    .max(max, `Choose at most ${max}.`)
    .default([])
    .transform((list) => [...new Set(list)]);

export const pictureSchema = z
  .object({
    fileId: z.uuid().nullable().default(null),
    path: z
      .string()
      .max(120)
      .regex(/^[a-z0-9-]+(\/[a-z0-9-]+)*\.(webp|jpg|png)$/, 'That picture is not known.')
      .nullable()
      .default(null),
    alt: free(200),
    cutout: z.boolean().default(false),
  })
  .refine((value) => (value.fileId === null) !== (value.path === null), 'Add a picture.');

const heading = z.object({ eyebrow: free(60), title: text(80, 'The title cannot be empty.'), intro: z.string().trim().max(300).nullish().transform((value) => value || null) });

const described = pictureSchema.refine((value) => value.alt.length > 0, 'Describe the picture.');

export const landingContentSchema = z.object({
  hero: z.object({
    tagline: text(80, 'The tagline cannot be empty.'),
    ctaLabel: text(40, 'The button needs a label.'),
    highlights: z.tuple([text(28), text(28), text(28)]),
  }),
  headings: z.object({
    collections: heading,
    featured: heading,
    customise: heading,
    process: heading,
    gallery: heading,
    offers: heading,
    bulk: heading,
    reviews: heading,
    contact: heading,
  } satisfies Record<LandingSectionKey, typeof heading>),
  customise: z.object({
    pictures: z.object({ tall: described, round: described, floating: pictureSchema }),
    steps: z.array(z.object({ label: text(24), title: text(80), body: text(240), examples: free(300) })).min(1).max(8),
    ctaLabel: text(40, 'The button needs a label.'),
  }),
  story: z.object({
    label: free(40),
    headline: z.tuple([text(20), text(20)]),
    text: text(1500, 'Write the story.'),
    portrait: described,
    pictures: z
      .array(z.object({ id: text(60), title: text(24, 'Every picture needs a title.'), picture: pictureSchema }))
      .min(STORY_MIN_PICTURES, `Use at least ${STORY_MIN_PICTURES} moving pictures.`)
      .max(STORY_MAX_PICTURES),
  }),
  /** Empty lists leave the website's own choice: featured pieces, every collection, offers marked for the page. */
  landingProductIds: ids(8),
  landingCollectionIds: ids(12),
  landingOfferIds: ids(3),
});

export const homeContentSchema = z.object({
  home: z.object({ eyebrow: free(40), title: text(80, 'The title cannot be empty.'), subtitle: free(200), primaryCtaLabel: text(30), secondaryCtaLabel: free(30) }),
  homePromo: z
    .object({
      isActive: z.boolean(),
      title: free(80),
      body: free(240),
      linkLabel: free(40),
      linkHref: z
        .string()
        .trim()
        .max(200)
        .default('')
        .refine((value) => value === '' || /^\/(?![/\\])/.test(value), 'The link must be a page on this site, starting with /.'),
    })
    .refine((value) => !value.isActive || value.title.length > 0, { path: ['title'], message: 'Add a title or turn the banner off.' }),
  homeProductIds: ids(8),
  homeOfferIds: ids(3),
});

export type LandingSaved = z.output<typeof landingContentSchema>;
export type HomeSaved = z.output<typeof homeContentSchema>;

export const publishContentSchema = z.object({
  landing: landingContentSchema,
  home: homeContentSchema,
  landingReviewIds: ids(12),
  /** New main photos for products: they change the shop too. */
  productPhotos: z.record(z.uuid(), z.object({ fileId: z.uuid(), alt: text(200, 'Describe the picture.') })).default({}),
});

/** What the website reads: null until the admin has published something. */
export interface PublishedLanding {
  saved: LandingSaved | null;
}
export interface PublishedHome {
  saved: HomeSaved | null;
}

/** What the content editor opens with. */
export interface ContentEditorData {
  landing: LandingSaved | null;
  home: HomeSaved | null;
  landingReviewIds: Uuid[];
  reviewChoices: { value: Uuid; label: string }[];
  publishedAt: IsoDateTime | null;
}

/* ---- Settings ---- */

const optionalMobile = z
  .string()
  .trim()
  .nullish()
  .transform((value) => (value ?? '').replace(/[\s-]/g, ''))
  .pipe(z.union([z.literal(''), z.string().regex(/^(\+91|91|0)?[6-9]\d{9}$/, 'Enter a 10-digit Indian mobile number.')]))
  .transform((value) => (value ? `+91${value.slice(-10)}` : null));

const optionalEmail = z
  .string()
  .trim()
  .toLowerCase()
  .nullish()
  .transform((value) => value || '')
  .pipe(z.union([z.literal(''), z.email('Enter a valid email address.')]))
  .transform((value) => value || null);

export const SOCIAL_LINKS_MAX = SOCIAL_PLATFORM_KEYS.length;

/** The address must start with https:// and belong to the chosen site, so a link cannot point elsewhere by mistake. */
const socialLinkSchema = z
  .object({
    platform: z.enum(SOCIAL_PLATFORM_KEYS as [SocialPlatform, ...SocialPlatform[]], { error: 'Choose the site.' }),
    url: z.string({ error: 'Enter the page link.' }).trim().min(1, 'Enter the page link.').max(300, 'Use at most 300 characters.'),
  })
  .superRefine((value, context) => {
    const { label, hosts } = SOCIAL_PLATFORMS[value.platform];
    let host = '';
    try {
      const url = new URL(value.url);
      host = url.protocol === 'https:' ? url.hostname.toLowerCase().replace(/^(www|m)\./, '') : '';
    } catch {
      host = '';
    }
    if (!(hosts as readonly string[]).some((item) => host === item || host.endsWith(`.${item}`))) {
      context.addIssue({ code: 'custom', path: ['url'], message: `Use the full ${label} link, starting with https://${hosts[0]}/` });
    }
  });

export const settingsSchema = z.object({
  whatsappE164: optionalMobile,
  phoneE164: optionalMobile,
  email: optionalEmail,
  instagramUrl: z
    .string()
    .trim()
    .nullish()
    .transform((value) => value || '')
    .pipe(z.union([z.literal(''), z.string().regex(/^https:\/\/(www\.)?instagram\.com\/[A-Za-z0-9._]+\/?$/, 'Use the full profile link, such as https://www.instagram.com/yourname')]))
    .transform((value) => value || null),
  socialLinks: z
    .array(socialLinkSchema)
    .max(SOCIAL_LINKS_MAX)
    .default([])
    .refine((links) => new Set(links.map((link) => link.platform)).size === links.length, 'Each site can be added once.'),
  adminNotifyEmail: optionalEmail,
  /** How a customer pays the shop directly (UPI, bank account, PayPal). Shown only on an order with money due. */
  paymentInstructions: z.string().trim().max(2000, 'Use at most 2000 characters.').default(''),
  alerts: z.object({ newOrder: z.boolean(), newRequest: z.boolean(), contactForm: z.boolean(), lowStock: z.boolean() }),
  showStockNumbers: z.boolean(),
  lowStockDefault: z.number({ error: 'Use a whole number, 0 or more.' }).int('Use a whole number, 0 or more.').min(0, 'Use a whole number, 0 or more.').max(10_000),
});

export interface StoreSettings extends SiteSettings {
  adminNotifyEmail: string | null;
  paymentInstructions: string;
  alerts: { newOrder: boolean; newRequest: boolean; contactForm: boolean; lowStock: boolean };
  showStockNumbers: boolean;
  lowStockDefault: number;
}

/* ---- Contact form and enquiries ---- */

export const contactSchema = z.object({
  name: text(80, 'Enter your name.'),
  email: z.string({ error: 'Enter your email address.' }).trim().toLowerCase().pipe(z.email('Enter a valid email address.').max(254)),
  mobile: z
    .string()
    .trim()
    .nullish()
    .transform((value) => value || null)
    .pipe(mobileSchema.nullable()),
  message: z.string({ error: 'Write your message.' }).trim().min(10, 'Write at least 10 characters.').max(2000, 'Use at most 2000 characters.'),
  /** A box people never see. A program that fills it in is ignored. */
  website: z.string().max(200).default(''),
});

export const enquiryStatusSchema = z.object({ status: z.enum(['new', 'replied', 'closed']) });
export const enquiryNoteSchema = z.object({ body: text(1000, 'Write a note.') });

export interface Enquiry {
  id: Uuid;
  name: string;
  email: string;
  phoneE164: string | null;
  subject: string;
  message: string;
  createdAt: IsoDateTime;
  status: 'new' | 'replied' | 'closed';
  notes: { id: Uuid; at: IsoDateTime; body: string }[];
}

/** Page content, business settings and the contact form (PRD 5.17, 5.19). */
import { DEFAULT_SETTINGS, DEFAULT_SITE } from '@nat/contracts/content/defaults';
import type { SiteSettings } from '@nat/contracts/content/landing';
import type {
  contactSchema,
  ContentEditorData,
  Enquiry,
  HomeSaved,
  LandingSaved,
  PictureRef,
  publishContentSchema,
  settingsSchema,
  StoreSettings,
} from '@nat/contracts/content/site';
import type { z } from 'zod';
import type { Audit, RequestContext } from '../../core/audit/audit';
import type { Database } from '../../core/db/database';
import { notFound } from '../../core/errors/app-error';
import type { AlertKind, AlertsPort } from '../../core/ports/alerts.port';
import type { CatalogPort } from '../../core/ports/catalog.port';
import type { FilesPort } from '../../core/ports/files.port';
import type { NotificationsPort } from '../../core/ports/notifications.port';
import type { ReviewsPort } from '../../core/ports/reviews.port';
import type { Queue } from '../../core/queue/queue';
import { queueRevalidate } from '../../core/queue/revalidate';
import { getSetting, putSetting } from '../../core/settings/settings';
import * as repository from './content.repository';

const SETTINGS_KEY = 'shop';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface ContentDeps {
  database: Database;
  audit: Audit;
  queue: Queue;
  files: FilesPort;
  catalog: () => CatalogPort;
  reviews: () => ReviewsPort;
  notifications: NotificationsPort;
  /** Used until the admin sets an address for alerts. */
  fallbackNotifyEmail?: string;
  adminBaseUrl: string;
}

export interface Actor {
  userId: string;
  context: RequestContext;
}

/** Every uploaded picture named anywhere in a saved page. */
function picturesIn(value: unknown, found: PictureRef[] = []): PictureRef[] {
  if (Array.isArray(value)) for (const item of value) picturesIn(item, found);
  else if (value && typeof value === 'object') {
    if ('fileId' in value && 'cutout' in value) found.push(value as PictureRef);
    else for (const item of Object.values(value)) picturesIn(item, found);
  }
  return found;
}

export type ContentService = ReturnType<typeof createContentService>;

export function createContentService(deps: ContentDeps) {
  const { database, audit, queue, files, notifications } = deps;

  async function settings(): Promise<StoreSettings> {
    const saved = await getSetting<Partial<StoreSettings>>(database.db, SETTINGS_KEY);
    return { ...DEFAULT_SETTINGS, ...saved, alerts: { ...DEFAULT_SETTINGS.alerts, ...saved?.alerts }, serviceAreas: DEFAULT_SITE.serviceAreas };
  }

  const alerts: AlertsPort = {
    async adminEmail(kind: AlertKind) {
      const current = await settings();
      // Reviews and system warnings have no switch.
      if (kind !== 'review' && kind !== 'system' && !current.alerts[kind]) return undefined;
      return current.adminNotifyEmail ?? deps.fallbackNotifyEmail;
    },
  };

  /** A saved page with an address filled in for each uploaded picture. */
  async function withAddresses<T>(saved: T): Promise<T> {
    const copy = structuredClone(saved);
    const pictures = picturesIn(copy);
    const refs = await files.refs(pictures.flatMap((item) => (item.fileId ? [item.fileId] : [])));
    for (const item of pictures) {
      const ref = item.fileId ? refs.get(item.fileId) : undefined;
      item.url = ref?.url ?? null;
      item.width = ref?.width ?? null;
      item.height = ref?.height ?? null;
    }
    return copy;
  }

  async function block<T>(key: 'landing' | 'home'): Promise<{ saved: T; at: Date } | null> {
    const row = await repository.findBlock(database.db, key);
    return row ? { saved: await withAddresses(row.data as T), at: row.updatedAt } : null;
  }

  return {
    alerts,
    settings,

    async site(): Promise<SiteSettings> {
      const { whatsappE164, phoneE164, email, instagramUrl, socialLinks, serviceAreas } = await settings();
      return { whatsappE164, phoneE164, email, instagramUrl, socialLinks, serviceAreas };
    },

    async saveSettings(input: z.output<typeof settingsSchema>, actor: Actor): Promise<StoreSettings> {
      const before = await settings();
      await database.withTx(async (tx) => {
        await putSetting(tx.db, SETTINGS_KEY, input);
        // Contact details are not copied into the audit trail: only which ones changed.
        const changed = (Object.keys(input) as (keyof typeof input)[]).filter((key) => JSON.stringify(input[key]) !== JSON.stringify(before[key]));
        await audit.record(tx, { actorUserId: actor.userId, actorRole: 'admin', action: 'settings.changed', entityType: 'settings', entityId: SETTINGS_KEY, after: { changed } }, actor.context);
        await queueRevalidate(queue, tx, ['content', 'catalog']);
      });
      return settings();
    },

    async published<T>(key: 'landing' | 'home'): Promise<{ saved: T | null }> {
      return { saved: (await block<T>(key))?.saved ?? null };
    },

    async editor(): Promise<ContentEditorData> {
      const [landing, home, reviews] = await Promise.all([block<LandingSaved>('landing'), block<HomeSaved>('home'), deps.reviews().choices()]);
      const at = [landing?.at, home?.at].filter((value): value is Date => Boolean(value)).sort((a, b) => b.getTime() - a.getTime())[0];
      return { landing: landing?.saved ?? null, home: home?.saved ?? null, landingReviewIds: reviews.landingIds, reviewChoices: reviews.choices, publishedAt: at?.toISOString() ?? null };
    },

    async publish(input: z.output<typeof publishContentSchema>, actor: Actor): Promise<ContentEditorData> {
      const uploaded = picturesIn([input.landing, input.home]).flatMap((item) => (item.fileId ? [item.fileId] : []));
      await database.withTx(async (tx) => {
        await files.assertPublicImages(tx, [...uploaded, ...Object.values(input.productPhotos).map((item) => item.fileId)]);
        await repository.saveBlock(tx.db, 'landing', input.landing, actor.userId);
        await repository.saveBlock(tx.db, 'home', input.home, actor.userId);
        for (const [productId, photo] of Object.entries(input.productPhotos)) await deps.catalog().setMainImage(tx, productId, photo.fileId, photo.alt);
        await deps.reviews().setLandingFeatured(tx, input.landingReviewIds);
        await audit.record(tx, { actorUserId: actor.userId, actorRole: 'admin', action: 'content.published', entityType: 'content', entityId: 'landing+home', after: { pictures: uploaded.length, productPhotos: Object.keys(input.productPhotos).length } }, actor.context);
        await queueRevalidate(queue, tx, ['content', 'catalog', 'offers', 'reviews']);
      });
      return this.editor();
    },

    /** A message from the contact form: saved for the admin and emailed to the business address. */
    async contact(input: z.output<typeof contactSchema>): Promise<void> {
      // Answered as if it worked, so a program learns nothing.
      if (input.website) return;
      const current = await settings();
      const to = current.alerts.contactForm ? (current.email ?? current.adminNotifyEmail ?? deps.fallbackNotifyEmail) : undefined;
      const firstLine = input.message.split(/\r?\n/)[0]!.trim();
      const subject = firstLine.length > 70 ? `${firstLine.slice(0, 67)}…` : firstLine;
      await database.withTx(async (tx) => {
        const row = await repository.insertEnquiry(tx.db, { name: input.name, email: input.email, phone: input.mobile, subject, message: input.message });
        if (to) {
          await notifications.queueEmail(tx, {
            template: 'enquiry_received',
            to,
            data: {
              subject: 'New message from the website',
              lines: [`From ${input.name} (${input.email})`, input.message],
              linkUrl: new URL('/enquiries', deps.adminBaseUrl).toString(),
              linkLabel: 'Open enquiries',
            },
            relatedEntityType: 'enquiry',
            relatedEntityId: row.id,
          });
        }
      });
    },

    async enquiries(page: number, pageSize: number): Promise<{ items: Enquiry[]; total: number }> {
      const { rows, total } = await repository.pageEnquiries(database.db, page, pageSize);
      const notes = await repository.notesOf(database.db, rows.map((row) => row.id));
      return { items: rows.map((row) => toEnquiry(row, notes)), total };
    },

    async setEnquiryStatus(id: string, status: Enquiry['status'], actor: Actor): Promise<Enquiry> {
      const row = await find(id);
      await database.withTx(async (tx) => {
        await repository.updateEnquiry(tx.db, id, { status });
        await audit.record(tx, { actorUserId: actor.userId, actorRole: 'admin', action: 'enquiry.status_changed', entityType: 'enquiry', entityId: id, before: { status: row.status }, after: { status } }, actor.context);
      });
      return one(id);
    },

    async addEnquiryNote(id: string, body: string, actor: Actor): Promise<Enquiry> {
      await find(id);
      await database.withTx(async (tx) => {
        const note = await repository.insertNote(tx.db, { enquiryId: id, authorUserId: actor.userId, body });
        await audit.record(tx, { actorUserId: actor.userId, actorRole: 'admin', action: 'enquiry.note_added', entityType: 'enquiry', entityId: id, after: { noteId: note.id } }, actor.context);
      });
      return one(id);
    },
  };

  async function find(id: string) {
    const row = UUID.test(id) ? await repository.findEnquiry(database.db, id) : null;
    if (!row) throw notFound('That enquiry was not found.');
    return row;
  }

  async function one(id: string) {
    return toEnquiry(await find(id), await repository.notesOf(database.db, [id]));
  }

  function toEnquiry(row: repository.EnquiryRow, notes: repository.EnquiryNoteRow[]): Enquiry {
    return {
      id: row.id,
      name: row.name,
      email: row.email,
      phoneE164: row.phone,
      subject: row.subject,
      message: row.message,
      createdAt: row.createdAt.toISOString(),
      status: row.status,
      notes: notes.filter((note) => note.enquiryId === row.id).map((note) => ({ id: note.id, at: note.createdAt.toISOString(), body: note.body })),
    };
  }
}

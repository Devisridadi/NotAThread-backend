// Adds the five shop collections and their subcategories as real (not sample) rows. Safe to run
// again: anything already there is left as it is. Products and pictures are added in the admin.
//   npm run catalog:init
import { loadEnv } from '../src/core/config/env';
import { createDatabase } from '../src/core/db/database';
import { collections, subcategories } from '../src/core/db/schema/catalog.schema';
import { runScript } from './run-script';

const COLLECTIONS: { slug: string; name: string; description: string; subcategories: [string, string][] }[] = [
  {
    slug: 'wedding',
    name: 'Wedding',
    description: 'Couple monograms, names and floral borders spun in wool.',
    subcategories: [['couple-monograms', 'Couple Monograms'], ['name-boards', 'Name Boards']],
  },
  {
    slug: 'custom-frames',
    name: 'Custom Frames',
    description: 'Framed tufted artwork and mirrors, made around your idea.',
    subcategories: [['jersey-frames', 'Jersey Frames'], ['mirror-frames', 'Mirror Frames']],
  },
  {
    slug: 'pet-portraits',
    name: 'Custom Pet Portraits',
    description: 'Every whisker, ear tilt and soulful gaze held in yarn.',
    subcategories: [['dog-portraits', 'Dog Portraits'], ['cat-portraits', 'Cat Portraits']],
  },
  {
    slug: 'mini-crafts',
    name: 'Mini Crafts',
    description: 'Small tufted pieces for desks, bags and gifting.',
    subcategories: [['desk-holders', 'Desk Holders'], ['mats', 'Mats'], ['coasters', 'Coasters']],
  },
  {
    slug: 'custom-rugs',
    name: 'Custom Rugs',
    description: 'Sculpted rugs in the shapes and characters you love.',
    subcategories: [['food-shapes', 'Food Shapes'], ['character-rugs', 'Character Rugs']],
  },
];

await runScript(async () => {
  const env = loadEnv();
  const database = createDatabase(env.DATABASE_URL, 2, () => undefined);
  try {
    await database.withTx(async ({ db }) => {
      for (const [index, item] of COLLECTIONS.entries()) {
        await db
          .insert(collections)
          .values({ slug: item.slug, name: item.name, description: item.description, sortOrder: index + 1 })
          .onConflictDoNothing();
      }
      const ids = new Map((await db.select({ id: collections.id, slug: collections.slug }).from(collections)).map((r) => [r.slug, r.id]));
      for (const item of COLLECTIONS) {
        for (const [index, [slug, name]] of item.subcategories.entries()) {
          await db
            .insert(subcategories)
            .values({ collectionId: ids.get(item.slug)!, slug, name, sortOrder: index + 1 })
            .onConflictDoNothing();
        }
      }
      const total = await db.select({ id: collections.id }).from(collections);
      console.log(`Done. The shop has ${total.length} collections.`);
    });
  } finally {
    await database.close();
  }
});

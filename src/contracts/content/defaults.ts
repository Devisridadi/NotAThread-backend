/**
 * The words and pictures the website shows until the admin publishes others. `web` and the admin's editor
 * both start from here. Picture paths are below each app's image folder.
 */
import type { SiteSettings } from './landing';
import type { HomeSaved, LandingSaved, PictureRef, StoreSettings } from './site';

const picture = (path: string, alt: string, cutout = false): PictureRef => ({ fileId: null, path, alt, cutout });
const piece = (name: string, alt: string) => picture(`collections/${name}.webp`, alt, true);
const story = (name: string, title: string) => ({ id: name, title, picture: picture(`story/${name}.webp`, title) });

export const DEFAULT_LANDING: LandingSaved = {
  hero: {
    tagline: 'Not Just a Thread, It’s Your Story.',
    ctaLabel: 'Explore Collections',
    highlights: ['Handmade with Care', 'Premium Quality', 'Worldwide Shipping'],
  },
  headings: {
    collections: {
      eyebrow: 'Our collections',
      title: 'Five worlds, one thread',
      intro: 'Choose where to begin. Every collection can be made around your colours, names and memories.',
    },
    featured: { eyebrow: 'From the studio', title: 'Featured pieces', intro: null },
    customise: {
      eyebrow: 'Made around you',
      title: 'Customise your own',
      intro: 'Send us your idea and a reference photograph. We review it and send you a quotation to accept or decline.',
    },
    process: { eyebrow: 'How it works', title: 'Two paths to your piece', intro: null },
    gallery: { eyebrow: 'Customer creations', title: 'Pieces that found a home', intro: null },
    offers: { eyebrow: 'For you', title: 'Offers and highlights', intro: null },
    bulk: {
      eyebrow: 'Bulk and event orders',
      title: 'Many pieces, one story',
      intro: 'Tell us the occasion, quantity and date. We reply with a bulk quotation.',
    },
    reviews: { eyebrow: 'Reviews', title: 'What customers say', intro: null },
    contact: { eyebrow: 'Get in touch', title: 'Talk to us', intro: null },
  },
  customise: {
    pictures: {
      tall: piece('frame-jersey-seven', 'Example of a framed tufted jersey'),
      round: picture('photos/detail-pet.jpg', 'Example of a tufted pet portrait'),
      floating: piece('rug-web-hero', ''),
    },
    steps: [
      { label: 'Choose a product', title: 'What shall we make?', body: 'Start with the kind of piece you have in mind.', examples: 'Wedding piece, Custom frame, Pet portrait, Mini craft, Custom rug' },
      { label: 'Share a reference', title: 'Share a reference picture', body: 'A photograph or sketch shows us the face, shape or mood you want.', examples: 'Your pet, A couple, Your room, A sketch' },
      { label: 'Pick your options', title: 'Size, colours and design', body: 'Tell us how large it should be, which colours you like and the style you prefer.', examples: 'Size, Yarn colours, Shape, Names and dates' },
      { label: 'Describe it', title: 'Tell us about it', body: 'Add anything we should know: who it is for, where it will go and when you need it.', examples: 'The occasion, The room, The date' },
      { label: 'Request a quote', title: 'Ask for your quotation', body: 'We review your request and send a price to your account. You choose whether to accept it.', examples: 'Review, Quotation, Your decision' },
    ],
    ctaLabel: 'Start your custom order',
  },
  story: {
    label: 'Behind the threads',
    headline: ['Every thread', 'has a story'],
    text: [
      'Not a Thread began with a simple belief: the objects inside our homes should carry warmth, memory and human touch.',
      'We turn ordinary yarn into handmade art: wedding keepsakes, custom frames, soulful pet portraits, mini crafts and expressive tufted rugs.',
    ].join('\n\n'),
    portrait: picture('story/portrait.webp', 'Hands guiding a tufting gun through stretched cloth'),
    pictures: [
      story('studio-craft', 'Tufting'),
      story('detail-yarn', 'Yarn'),
      story('detail-rug', 'Carving'),
      story('detail-wedding', 'Finishing'),
      story('wedding-rug', 'Wedding keepsakes'),
      story('pet-portrait', 'Pet portraits'),
      story('hero-rug', 'Rugs'),
      story('custom-portrait', 'Portraits'),
      story('detail-pet', 'Details'),
    ],
  },
  landingProductIds: [],
  landingCollectionIds: [],
  landingOfferIds: [],
};

export const DEFAULT_HOME: HomeSaved = {
  home: {
    eyebrow: 'Welcome back',
    title: 'Pick up where you left off',
    subtitle: 'Browse handmade pieces, follow your requests and manage your account.',
    primaryCtaLabel: 'Continue shopping',
    secondaryCtaLabel: 'My orders',
  },
  homePromo: { isActive: false, title: '', body: '', linkLabel: '', linkHref: '' },
  homeProductIds: [],
  homeOfferIds: [],
};

/**
 * The owner's own WhatsApp and phone number (given on 3 December 2026), Instagram page and email
 * (10 December), shown until Admin, Settings saves others. Nothing here is invented.
 */
export const DEFAULT_SITE: SiteSettings = {
  whatsappE164: '+919014202554',
  phoneE164: '+919014202554',
  email: 'notathreadofficial@gmail.com',
  instagramUrl: 'https://www.instagram.com/notathreadofficial/',
  socialLinks: [],
  serviceAreas: ['Visakhapatnam', 'Anakapalli'],
};

export const DEFAULT_SETTINGS: StoreSettings = {
  ...DEFAULT_SITE,
  adminNotifyEmail: null,
  paymentInstructions: '',
  alerts: { newOrder: true, newRequest: true, contactForm: true, lowStock: true },
  showStockNumbers: false,
  lowStockDefault: 3,
};

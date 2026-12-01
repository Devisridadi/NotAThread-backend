/** Public and customer paths of the web app (ARCHITECTURE.md 1.2). Never hard-code a path in a component. */
const seg = encodeURIComponent;

export const routes = {
  landing: () => '/',
  landingCollections: () => '/#collections',
  landingAbout: () => '/#story',
  landingReviews: () => '/#reviews',
  collections: { detail: (slug: string) => `/collections/${seg(slug)}` },
  /** The same collections, inside the signed-in customer pages: opened on the shop page. */
  customerCollections: {
    detail: (slug: string) => `/home/products?collection=${seg(slug)}#collection`,
    subcategory: (slug: string, sub: string) => `/home/products?collection=${seg(slug)}&sub=${seg(sub)}#collection`,
  },
  products: {
    list: () => '/products',
    /** Every piece, with search and filters. */
    all: () => '/products/all',
    detail: (slug: string) => `/products/${seg(slug)}`,
  },
  /** A collection opened on the public shop page. */
  shopCollections: {
    detail: (slug: string) => `/products?collection=${seg(slug)}#collection`,
    subcategory: (slug: string, sub: string) => `/products?collection=${seg(slug)}&sub=${seg(sub)}#collection`,
  },
  /** The cart of a visitor who has not signed in. */
  guestCart: () => '/your-cart',
  /** The shop and product pages, inside the signed-in customer pages. */
  customerProducts: {
    list: () => '/home/products',
    /** Every piece, with search and filters. */
    all: () => '/home/products/all',
    detail: (slug: string) => `/home/products/${seg(slug)}`,
  },
  contact: () => '/contact',
  customerContact: () => '/home/contact',
  privacy: () => '/privacy',
  terms: () => '/terms',
  auth: {
    login: () => '/login',
    /** Sign in, then continue to a page of this site. */
    loginThen: (next: string) => `/login?next=${seg(next)}`,
    register: () => '/register',
    forgotPassword: () => '/forgot-password',
    resetPassword: () => '/reset-password',
  },
  home: () => '/home',
  cart: () => '/cart',
  checkout: () => '/checkout',
  account: {
    profile: () => '/account',
    addresses: () => '/account/addresses',
    wishlist: () => '/account/wishlist',
    notifications: () => '/account/notifications',
    newReview: () => '/account/reviews/new',
  },
  orders: {
    list: () => '/account/orders',
    detail: (ref: string) => `/account/orders/${seg(ref)}`,
  },
  customOrders: {
    list: () => '/account/custom-orders',
    detail: (ref: string) => `/account/custom-orders/${seg(ref)}`,
    new: () => '/custom-orders/new',
    newBulk: () => '/bulk-orders/new',
  },
} as const;

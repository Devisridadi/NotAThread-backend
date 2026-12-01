/** Paths below `/api/v1` for the shop (ARCHITECTURE.md 3.1). The sign-in paths are in `auth.ts`. */
const seg = encodeURIComponent;

export const shopPaths = {
  collections: '/collections',
  collection: (slug: string) => `/collections/${seg(slug)}`,
  products: '/products',
  product: (slug: string) => `/products/${seg(slug)}`,
  admin: {
    collections: '/admin/collections',
    collection: (id: string) => `/admin/collections/${seg(id)}`,
    collectionsReorder: '/admin/collections/reorder',
    subcategories: '/admin/subcategories',
    subcategory: (id: string) => `/admin/subcategories/${seg(id)}`,
    subcategoriesReorder: '/admin/subcategories/reorder',
    products: '/admin/products',
    product: (id: string) => `/admin/products/${seg(id)}`,
    productAction: (id: string, action: 'publish' | 'unpublish' | 'archive' | 'feature') =>
      `/admin/products/${seg(id)}/${action}`,
  },
} as const;

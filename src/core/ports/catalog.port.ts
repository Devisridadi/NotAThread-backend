import type { CustomisationField, FileRef, Product } from '@nat/contracts/entities';
import type { FulfilmentType } from '@nat/contracts/enums';
import type { Tx } from '../db/database';

/** One choice of a product, with what a cart or an order needs to know about it right now. */
export interface PurchasableVariant {
  variantId: string;
  productId: string;
  slug: string;
  name: string;
  sku: string;
  /** For example "60 × 40 cm, Plum". */
  variantLabel: string | null;
  image: FileRef | null;
  collectionId: string;
  fulfilmentType: FulfilmentType;
  pricePaise: number;
  freeDelivery: boolean;
  customisationFields: CustomisationField[];
  /** Pieces that can be bought now; null for pieces that keep no stock. */
  availableQuantity: number | null;
  /** Published, in a visible collection, switched on and priced: it can be bought. */
  orderable: boolean;
}

export interface MadeToOrderProduct {
  productId: string;
  name: string;
  accepting: boolean;
  leadTimeDays: number;
}

export interface ProductName {
  id: string;
  name: string;
  slug: string;
  collectionId: string;
  image: FileRef | null;
  /** Published and in a visible collection: it may be named or chosen. */
  public: boolean;
}

export interface CollectionName {
  id: string;
  name: string;
  image: FileRef | null;
  visible: boolean;
}

export interface CatalogPort {
  /** Replaces a product's first photo with this ready, public picture (the content editor). */
  setMainImage(tx: Tx, productId: string, fileId: string, alt: string): Promise<void>;
  /** The id of a product anyone may see, by its web address. */
  publicProductId(slug: string): Promise<string | null>;
  /** Names and first pictures of products, in any state (for records made earlier). Unknown ids are left out. */
  productNames(ids: string[]): Promise<Map<string, ProductName>>;
  collectionNames(ids: string[]): Promise<Map<string, CollectionName>>;
  /** Keeps a product's rating figures, worked out from its approved reviews. */
  setRating(tx: Tx, productId: string, average: number | null, count: number): Promise<void>;
  /** Choices by id, in any state. Unknown ids are left out. */
  variants(ids: string[]): Promise<PurchasableVariant[]>;
  /** Published products by id (for the wishlist). */
  products(ids: string[]): Promise<Product[]>;
  madeToOrder(): Promise<MadeToOrderProduct[]>;
}

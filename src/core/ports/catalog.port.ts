import type { CustomisationField, FileRef, Product } from '@nat/contracts/entities';
import type { FulfilmentType } from '@nat/contracts/enums';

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

export interface CatalogPort {
  /** Choices by id, in any state. Unknown ids are left out. */
  variants(ids: string[]): Promise<PurchasableVariant[]>;
  /** Published products by id (for the wishlist). */
  products(ids: string[]): Promise<Product[]>;
  madeToOrder(): Promise<MadeToOrderProduct[]>;
}

/** How a cart line looks, with the reason it cannot be bought, if any. Shared by the cart and checkout. */
import type { CartIssue, CartLine } from '@nat/contracts/cart';
import type { CartRow } from './ports/cart.port';
import type { PurchasableVariant } from './ports/catalog.port';

export function lineOf(row: Pick<CartRow, 'lineId' | 'quantity' | 'customisation'>, variant: PurchasableVariant | undefined): CartLine | null {
  if (!variant) return null;
  let issue: CartIssue | null = null;
  let message: string | null = null;
  if (!variant.orderable) {
    issue = 'unavailable';
    message = 'This piece is no longer available.';
  } else if (variant.availableQuantity !== null && variant.availableQuantity < 1) {
    issue = 'out_of_stock';
    message = 'Sold out.';
  } else if (variant.availableQuantity !== null && variant.availableQuantity < row.quantity) {
    issue = 'not_enough_stock';
    message = `Only ${variant.availableQuantity} left.`;
  }
  return {
    id: row.lineId,
    productId: variant.productId,
    variantId: variant.variantId,
    slug: variant.slug,
    name: variant.name,
    variantLabel: variant.variantLabel,
    image: variant.image,
    fulfilmentType: variant.fulfilmentType,
    unitPricePaise: variant.pricePaise,
    quantity: row.quantity,
    lineTotalPaise: variant.pricePaise * row.quantity,
    customisation: row.customisation,
    availableQuantity: variant.availableQuantity,
    issue,
    message,
  };
}


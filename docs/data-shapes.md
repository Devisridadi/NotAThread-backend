# Can the tables hold what the admin screens show?

Checked on 1 December 2026: the admin app's own data shapes (beside its module services) against the
tables of ARCHITECTURE.md 2.4. These shapes are not yet in `src/contracts`; move them there before
their endpoints are built (ARCHITECTURE.md 0.12, rule 14).

Where a built screen needed something the blueprint's tables could not store, the table was extended,
so that today's behaviour can be kept. Nothing else was changed.

**3 December 2026:** the shapes were moved into `src/contracts` with tasks 7 to 18.

## Mismatches fixed in the tables

| Admin shape | Blueprint table | What was missing | What the database now has |
|---|---|---|---|
| Promotion `kind`: coupon, automatic, first_order, free_delivery, festival | `promotions.kind`: coupon, automatic | three kinds | `kind` allows all five. A code is required for `coupon` and refused for the others; all non-coupons apply by themselves (D17) |
| Enquiry status new, replied, closed | `contact_enquiries.status`: new, handled | two states | `new`, `replied`, `closed` |
| Enquiry `subject` and private `notes` | not present | both | `contact_enquiries.subject`; new table `enquiry_notes` (content module) |
| Email log status includes bounced | queued, sent, failed | one state | `bounced` allowed |
| Delivery method (own, courier, pick-up) and expected date | `delivery_records` | both | `delivery_records.method`, `expected_on` |
| Stock change kind includes damaged | five reasons | one reason | `damaged` allowed |
| Material category, cost per unit, supplier | `materials` | all three | `category`, `cost_per_unit_paise`, `supplier` |
| Material history: purchase, usage, wastage, correction, with cost | `material_usages` records use only | kind and cost | `material_usages.kind`, `cost_paise`; quantity may be negative |
| Made-to-order "Taking new orders" | none | the switch | `products.accepting_orders` |
| Review featured on the landing page and on the home page separately | one `is_featured` | two flags | `featured_on_landing`, `featured_on_home` (only for approved reviews) |

## Differences that need no column (the API converts or works them out)

| Admin shape | How it comes from the tables |
|---|---|
| Stock `reason` words (received, correction, order, cancelled_order) | `restock`, `manual_adjust`, `order_placed`, `order_cancelled` |
| Stock `reserved` | quantities on placed orders that are not delivered (stock is taken when the order is placed, D6) |
| Promotion `value` (whole percent or paise), `collectionIds`, `usedCount` | `percent_bps` or `fixed_paise`; `applies_to`; count of `promotion_redemptions` |
| Delivery rules `freeAbovePaise`, `notServiceableMessage` | a global `delivery_rules` row; a `site_settings` key |
| Store settings, alerts, stock display | `site_settings` rows |
| Content drafts (hero, headings, pictures, published time) | `content_blocks.data`; pictures become file ids |
| Order history `note` and `by`; `allReadyMade`; `canCustomerCancel` | `order_status_history.reason` and `actor_role`; worked out by the service |
| Order delivery `trackingNote` | `delivery_records.tracking_ref` |
| Request `events` timeline | no status-history table: built from the request, its quotations and `audit_logs` |
| Request `collectionName`, `orderRef`; message `from` | joins through ports; `author_role` |
| Customer `lastSeenAt`; review `userDisplayName`, `productName`, `flag` | from `sessions` and other tables, or worked out |
| Email log masked address | masked when read; the table keeps the address |

## Differences to settle before those endpoints are built

1. **Audit log address.** The screen shows an `ip` address. The table keeps only a keyed hash (privacy).
   Recommended: show a short part of the hash, or drop the column from the screen.
2. **Audit actor and target text.** The screen shows readable names; the table has ids. The API must join them.
3. **Reference numbers.** Sample data uses `NAT-2611-0012` and `CR-2611-0006`. The database makes
   `NAT-ORD-000012` and `NAT-CUS-000006` (D23).
4. **Custom order line.** `OrderItem.productId` in the contracts is required, but a custom order priced by a
   quotation may have no product. `order_items.product_id` may be empty; change the contract to `Uuid | null`.
5. **Sample ids** such as `cus-01` become UUIDs.
6. **Product and collection pictures** need the files module (`file_assets`) before they can be saved.

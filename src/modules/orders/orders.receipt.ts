/**
 * The receipt of an order (D13): a simple PDF without tax lines, kept in private storage. Its name follows
 * from what it says, so a new one is made only when something on it changes.
 */
import { createHash } from 'node:crypto';
import PDFDocument from 'pdfkit';
import { localityLine } from '@nat/contracts/countries';
import type { PrivateFileUrl } from '@nat/contracts/files';
import type { Database } from '../../core/db/database';
import type { PaymentsPort, Statement } from '../../core/ports/payments.port';
import type { Storage } from '../../core/storage/storage';
import { toOrder } from './orders.mapper';
import * as repository from './orders.repository';

const SECONDS = 300;
/** Bump when the layout changes, so old files are not reused. */
const LAYOUT = 1;

const KIND: Record<string, string> = { cod_collection: 'Cash on delivery', advance: 'Advance', balance: 'Balance', offline: 'Payment' };
const METHOD: Record<string, string> = { cash: 'cash', upi_offline: 'UPI', bank_transfer: 'bank transfer', other: 'other' };

const rupees = (paise: number) => `Rs. ${(paise / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const day = (value: Date | string) => new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' }).format(new Date(value));
/** The built-in PDF font covers Latin text only; anything else is shown as "?". */
const plain = (value: string) => value.replace(/[×]/g, 'x').replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, '-').replace(/[^\x20-\x7e\xa0-\xff]/g, '?');

interface Receipt {
  ref: string;
  placedOn: string;
  status: string;
  billTo: string[];
  items: { name: string; detail: string | null; quantity: number; totalPaise: number }[];
  totals: { label: string; value: string; strong?: boolean }[];
  entries: { label: string; value: string }[];
}

function describe(row: repository.OrderRow, items: repository.ItemRow[], statement: Statement): Receipt {
  const order = toOrder(row, items);
  const address = order.shippingAddress;
  const { pricing } = order;
  return {
    ref: order.ref,
    placedOn: day(order.placedAt),
    status: order.status === 'cancelled' ? 'Cancelled' : order.status === 'delivered' ? `Delivered${order.deliveredAt ? ` ${day(order.deliveredAt)}` : ''}` : 'Open',
    billTo: [address.recipientName, [address.line1, address.line2, address.landmark].filter(Boolean).join(', '), localityLine(address)],
    items: order.items.map((item) => ({ name: item.nameSnapshot, detail: item.variantSnapshot, quantity: item.quantity, totalPaise: item.lineTotalPaise })),
    totals: [
      { label: 'Subtotal', value: rupees(pricing.subtotalPaise) },
      ...(pricing.discountPaise > 0 ? [{ label: 'Discount', value: `- ${rupees(pricing.discountPaise)}` }] : []),
      { label: 'Delivery', value: order.deliveryPending ? 'To be added' : rupees(pricing.deliveryChargePaise) },
      { label: 'Total', value: rupees(pricing.totalPaise), strong: true },
      { label: 'Received', value: rupees(order.paidPaise) },
      ...(order.refundedPaise > 0 ? [{ label: 'Paid back', value: rupees(order.refundedPaise) }] : []),
      { label: 'Balance due', value: rupees(order.balancePaise), strong: true },
    ],
    entries: [
      ...statement.payments.map((item) => ({ label: `${day(item.receivedAt)}  ${KIND[item.kind] ?? item.kind}, ${METHOD[item.method] ?? item.method}`, value: rupees(item.amountPaise) })),
      ...statement.refunds.map((item) => ({ label: `${day(item.processedAt)}  Paid back`, value: `- ${rupees(item.amountPaise)}` })),
    ],
  };
}

function render(receipt: Receipt): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 50, info: { Title: `Receipt ${receipt.ref}`, Author: 'Not a Thread' } });
    const parts: Buffer[] = [];
    doc.on('data', (part: Buffer) => parts.push(part));
    doc.on('end', () => resolve(Buffer.concat(parts)));
    doc.on('error', reject);

    const line = (label: string, value: string, strong = false) => {
      const y = doc.y;
      doc.font(strong ? 'Helvetica-Bold' : 'Helvetica').text(plain(label), 50, y, { width: 350 });
      const bottom = doc.y;
      doc.text(plain(value), 400, y, { width: 145, align: 'right' });
      doc.y = Math.max(bottom, doc.y) + 3;
      doc.x = 50;
    };
    const rule = () => {
      doc.moveDown(0.5).moveTo(50, doc.y).lineTo(545, doc.y).strokeColor('#cccccc').stroke().moveDown(0.5);
    };

    doc.font('Helvetica-Bold').fontSize(20).fillColor('#421d36').text('Not a Thread');
    doc.fontSize(13).text('Receipt').moveDown(0.5);
    doc.font('Helvetica').fontSize(10).fillColor('#222222');
    doc.text(`Order ${receipt.ref}`).text(`Placed ${receipt.placedOn}`).text(`Status: ${receipt.status}`).moveDown();
    doc.font('Helvetica-Bold').text('For');
    doc.font('Helvetica');
    for (const part of receipt.billTo) doc.text(plain(part));
    rule();
    for (const item of receipt.items) {
      line(`${item.name} x ${item.quantity}`, rupees(item.totalPaise));
      if (item.detail) doc.font('Helvetica').fillColor('#666666').text(plain(item.detail), 50, doc.y, { width: 350 }).fillColor('#222222').moveDown(0.2);
    }
    rule();
    for (const total of receipt.totals) line(total.label, total.value, total.strong);
    if (receipt.entries.length > 0) {
      rule();
      doc.font('Helvetica-Bold').text('Payments', 50).moveDown(0.3);
      for (const entry of receipt.entries) line(entry.label, entry.value);
    }
    rule();
    doc.font('Helvetica').fillColor('#666666').text('This is a receipt, not a tax invoice.', 50);
    doc.end();
  });
}

export function createReceipts(deps: { database: Database; storage: Storage; payments: () => PaymentsPort }) {
  /** Makes the receipt as the order stands now, unless that file is already there. Returns its key. */
  async function ensure(row: repository.OrderRow): Promise<string> {
    const receipt = describe(row, await repository.itemsOf(deps.database.db, [row.id]), await deps.payments().statement(row.id));
    const version = createHash('sha256').update(JSON.stringify([LAYOUT, receipt])).digest('hex').slice(0, 20);
    const key = `receipts/${row.id}/${version}.pdf`;
    if (!(await deps.storage.read('private', key))) await deps.storage.write('private', key, await render(receipt), 'application/pdf');
    return key;
  }

  return {
    /** The worker's job. */
    async generate(orderId: string): Promise<void> {
      const row = await repository.findOrder(deps.database.db, repository.byIdOrRef(orderId));
      if (row) await ensure(row);
    },
    /** A short-lived address. The caller has already checked who is asking. */
    async address(row: repository.OrderRow): Promise<PrivateFileUrl> {
      const url = await deps.storage.signDownload({ bucket: 'private', key: await ensure(row), expiresSeconds: SECONDS });
      return { url, expiresAt: new Date(Date.now() + SECONDS * 1000).toISOString() };
    },
  };
}

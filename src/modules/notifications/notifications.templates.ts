/** The words of each email. Values are escaped; nothing private beyond what the reader needs. */
import type { EmailContent, EmailRequest, NoticeData, NoticeTemplate } from '../../core/ports/notifications.port';

const ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const escape = (value: string) => value.replace(/[&<>"']/g, (character) => ESCAPES[character]!);
const rupees = (paise: number) => `Rs. ${(paise / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export const subjectOf: Record<Exclude<EmailRequest['template'], NoticeTemplate>, string> = {
  password_reset: 'Reset your Not a Thread password',
  order_placed: 'We have received your order',
  order_received_admin: 'New order received',
  order_cancelled: 'Your order was cancelled',
};

/** The subject, which may name the order. */
export function subjectFor(request: EmailContent): string {
  if ('lines' in request.data) return request.data.subject;
  const subject = subjectOf[request.template as keyof typeof subjectOf];
  return 'ref' in request.data ? `${subject}: ${request.data.ref}` : subject;
}

function orderLines(data: { items: { name: string; quantity: number; lineTotalPaise: number }[]; totalPaise: number; deliveryPending?: boolean }) {
  const text = data.items.map((item) => `- ${item.name} x ${item.quantity}: ${rupees(item.lineTotalPaise)}`).join('\n');
  const html = data.items
    .map((item) => `<li>${escape(item.name)} &times; ${item.quantity}: ${escape(rupees(item.lineTotalPaise))}</li>`)
    .join('');
  const total = `${data.deliveryPending ? 'Total before delivery' : 'Total'}: ${rupees(data.totalPaise)}`;
  return { text: `${text}\n${total}`, html: `<ul>${html}</ul><p><strong>${escape(total)}</strong></p>` };
}

/** A heading, a few lines and one link. */
function notice(data: NoticeData): { subject: string; text: string; html: string } {
  const text = [
    ...(data.name ? [`Hello ${data.name},`] : []),
    ...data.lines,
    ...(data.linkUrl ? [`${data.linkLabel ?? 'Open it'}: ${data.linkUrl}`] : []),
    'Not a Thread',
  ].join('\n\n');
  return {
    subject: data.subject,
    text,
    html:
      (data.name ? `<p>Hello ${escape(data.name)},</p>` : '') +
      data.lines.map((line) => `<p>${escape(line)}</p>`).join('') +
      (data.linkUrl ? `<p><a href="${escape(data.linkUrl)}">${escape(data.linkLabel ?? 'Open it')}</a></p>` : '') +
      '<p>Not a Thread</p>',
  };
}

export function render(request: EmailContent): { subject: string; text: string; html: string } {
  if ('lines' in request.data) return notice(request.data);
  const subject = subjectFor(request);
  const named = request as Exclude<EmailContent, { template: NoticeTemplate }>;
  switch (named.template) {
    case 'password_reset': {
      const { name, resetUrl } = named.data;
      const intro = 'Use this link to choose a new password. It works once and ends 30 minutes after you asked for it.';
      const outro = 'If you did not ask for this, you can ignore this email. Your password stays the same.';
      return {
        subject,
        text: `Hello ${name},\n\n${intro}\n\n${resetUrl}\n\n${outro}\n\nNot a Thread`,
        html:
          `<p>Hello ${escape(name)},</p><p>${intro}</p>` +
          `<p><a href="${escape(resetUrl)}">Choose a new password</a></p><p>${outro}</p><p>Not a Thread</p>`,
      };
    }
    case 'order_placed': {
      const { name, ref, deliverTo, orderUrl } = named.data;
      const lines = orderLines(named.data);
      const pay = named.data.deliveryPending
        ? 'We will work out the delivery charge and tell you the new total. Please pay after that.'
        : 'Please pay for your order: we confirm it once the payment reaches us.';
      return {
        subject,
        text: `Hello ${name},\n\nThank you. We have received order ${ref}.\n\n${lines.text}\n\nDelivery to: ${deliverTo}\n${pay}\n\nSee your order: ${orderUrl}\n\nNot a Thread`,
        html:
          `<p>Hello ${escape(name)},</p><p>Thank you. We have received order <strong>${escape(ref)}</strong>.</p>${lines.html}` +
          `<p>Delivery to: ${escape(deliverTo)}<br>${pay}</p>` +
          `<p><a href="${escape(orderUrl)}">See your order</a></p><p>Not a Thread</p>`,
      };
    }
    case 'order_received_admin': {
      const { ref, customerName, deliverTo, orderUrl } = named.data;
      const lines = orderLines(named.data);
      return {
        subject,
        text: `New order ${ref} from ${customerName}.\n\n${lines.text}\n\nDelivery to: ${deliverTo}\n\nOpen it: ${orderUrl}`,
        html:
          `<p>New order <strong>${escape(ref)}</strong> from ${escape(customerName)}.</p>${lines.html}` +
          `<p>Delivery to: ${escape(deliverTo)}</p><p><a href="${escape(orderUrl)}">Open the order</a></p>`,
      };
    }
    case 'order_cancelled': {
      const { name, ref, reason, orderUrl } = named.data;
      const why = reason ? `\n\nReason: ${reason}` : '';
      return {
        subject,
        text: `Hello ${name},\n\nOrder ${ref} was cancelled.${why}\n\nSee your order: ${orderUrl}\n\nNot a Thread`,
        html:
          `<p>Hello ${escape(name)},</p><p>Order <strong>${escape(ref)}</strong> was cancelled.</p>` +
          (reason ? `<p>Reason: ${escape(reason)}</p>` : '') +
          `<p><a href="${escape(orderUrl)}">See your order</a></p><p>Not a Thread</p>`,
      };
    }
  }
}

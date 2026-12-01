/** The words of each email. Values are escaped; nothing private beyond what the reader needs. */
import type { EmailContent, EmailRequest } from '../../core/ports/notifications.port';

const ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const escape = (value: string) => value.replace(/[&<>"']/g, (character) => ESCAPES[character]!);
const rupees = (paise: number) => `Rs. ${(paise / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export const subjectOf: Record<EmailRequest['template'], string> = {
  password_reset: 'Reset your Not a Thread password',
  order_placed: 'We have received your order',
  order_received_admin: 'New order received',
  order_cancelled: 'Your order was cancelled',
};

/** The subject, which may name the order. */
export function subjectFor(request: EmailContent): string {
  return 'ref' in request.data ? `${subjectOf[request.template]}: ${request.data.ref}` : subjectOf[request.template];
}

function orderLines(data: { items: { name: string; quantity: number; lineTotalPaise: number }[]; totalPaise: number }) {
  const text = data.items.map((item) => `- ${item.name} x ${item.quantity}: ${rupees(item.lineTotalPaise)}`).join('\n');
  const html = data.items
    .map((item) => `<li>${escape(item.name)} &times; ${item.quantity}: ${escape(rupees(item.lineTotalPaise))}</li>`)
    .join('');
  return { text: `${text}\nTotal to pay on delivery: ${rupees(data.totalPaise)}`, html: `<ul>${html}</ul><p><strong>Total to pay on delivery: ${escape(rupees(data.totalPaise))}</strong></p>` };
}

export function render(request: EmailContent): { subject: string; text: string; html: string } {
  const subject = subjectFor(request);
  switch (request.template) {
    case 'password_reset': {
      const { name, resetUrl } = request.data;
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
      const { name, ref, deliverTo, orderUrl } = request.data;
      const lines = orderLines(request.data);
      return {
        subject,
        text: `Hello ${name},\n\nThank you. We have received order ${ref}.\n\n${lines.text}\n\nDelivery to: ${deliverTo}\nYou pay in cash when it arrives.\n\nSee your order: ${orderUrl}\n\nNot a Thread`,
        html:
          `<p>Hello ${escape(name)},</p><p>Thank you. We have received order <strong>${escape(ref)}</strong>.</p>${lines.html}` +
          `<p>Delivery to: ${escape(deliverTo)}<br>You pay in cash when it arrives.</p>` +
          `<p><a href="${escape(orderUrl)}">See your order</a></p><p>Not a Thread</p>`,
      };
    }
    case 'order_received_admin': {
      const { ref, customerName, deliverTo, orderUrl } = request.data;
      const lines = orderLines(request.data);
      return {
        subject,
        text: `New order ${ref} from ${customerName}.\n\n${lines.text}\n\nDelivery to: ${deliverTo}\n\nOpen it: ${orderUrl}`,
        html:
          `<p>New order <strong>${escape(ref)}</strong> from ${escape(customerName)}.</p>${lines.html}` +
          `<p>Delivery to: ${escape(deliverTo)}</p><p><a href="${escape(orderUrl)}">Open the order</a></p>`,
      };
    }
    case 'order_cancelled': {
      const { name, ref, reason, orderUrl } = request.data;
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

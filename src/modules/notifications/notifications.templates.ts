/** The words of each email. Values are escaped; nothing private beyond what the reader needs. */
import type { EmailRequest } from '../../core/ports/notifications.port';

const ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const escape = (value: string) => value.replace(/[&<>"']/g, (character) => ESCAPES[character]!);

export const subjectOf: Record<EmailRequest['template'], string> = {
  password_reset: 'Reset your Not a Thread password',
};

export function render(request: Pick<EmailRequest, 'template' | 'data'>): { subject: string; text: string; html: string } {
  const subject = subjectOf[request.template];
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

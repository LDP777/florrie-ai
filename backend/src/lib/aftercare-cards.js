import { z } from 'zod';
import { salonWallInstant } from './booking-preparation.js';

export const aftercareCardSchema = z.object({
  id: z.string().uuid().optional(),
  treatment_name: z.string().trim().min(1).max(200),
  treatment_id: z.string().uuid().nullable().default(null),
  icon: z.string().max(40).default('sparkles'),
  instructions: z.array(z.object({ title: z.string().trim().min(1).max(200), text: z.string().trim().min(1).max(5000) })).min(1).max(30),
  products: z.array(z.string().trim().max(200)).max(20).default([]),
  personal_note: z.string().trim().max(3000).default(''),
  send_after_hours: z.number().int().min(0).max(168).default(1),
  auto_send: z.boolean().default(false),
}).strict().refine(v => !v.auto_send || v.treatment_id, { message: 'Choose the treatment for automatic aftercare.', path: ['treatment_id'] });

const escape = value => String(value || '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const HOUR = 3600000;
export function aftercareDue(card, appointment, owner, now = Date.now()) {
  if (!card?.auto_send || !card.treatment_id || !card.enabled_at || appointment?.status !== 'completed'
    || owner?.owner_access_approved !== true
    || appointment.beautician_id !== card.beautician_id || owner?.id !== card.beautician_id
    || ![appointment.treatment_id, ...(appointment.extra_treatment_ids || [])].includes(card.treatment_id)) return null;
  const end = Date.parse(salonWallInstant(appointment.ends_at, owner.timezone || 'Europe/London'));
  const enabled = Date.parse(card.enabled_at);
  const hours = Number(card.send_after_hours);
  const due = end + hours * HOUR;
  if (![end, enabled, due].every(Number.isFinite) || !Number.isInteger(hours) || hours < 0 || hours > 168
    || end < enabled || end > now || due > now || due < now - 3 * 24 * HOUR) return null;
  return new Date(due).toISOString();
}

export function careEmail(card, client, owner) {
  const business = owner.business_name || owner.first_name || 'Your salon';
  const title = `${card.treatment_name} aftercare`;
  const steps = card.instructions.map(step => `${step.title}\n${step.text}`).join('\n\n');
  const products = card.products?.filter(Boolean).length ? `\n\nCare products\n${card.products.join('\n')}` : '';
  const text = `Hi ${client.first_name || 'there'},\n\nYour care guidance from ${business}.\n\n${title}\n\n${steps}${products}${card.personal_note ? `\n\n${card.personal_note}` : ''}\n\nIf you have any questions, contact ${business}.`;
  const html = `<main style="max-width:560px;margin:auto;padding:28px;color:#302523;background:#fffaf6;font-family:Arial,sans-serif"><p style="color:#8d405e">${escape(business)}</p><h1 style="font-family:Georgia,serif;font-size:28px">${escape(title)}</h1><p>Hi ${escape(client.first_name || 'there')}, here is your care guidance.</p>${card.instructions.map(step => `<section style="margin:24px 0"><h2 style="font-size:17px">${escape(step.title)}</h2><p style="line-height:1.6;white-space:pre-line">${escape(step.text)}</p></section>`).join('')}${card.products?.filter(Boolean).length ? `<h2 style="font-size:17px">Care products</h2><ul>${card.products.filter(Boolean).map(p => `<li>${escape(p)}</li>`).join('')}</ul>` : ''}${card.personal_note ? `<p style="white-space:pre-line">${escape(card.personal_note)}</p>` : ''}<p>If you have any questions, contact ${escape(business)}.</p></main>`;
  return { to: client.email, subject: `${title} from ${business}`, html, text, ...(owner.email ? { replyTo: owner.email } : {}) };
}

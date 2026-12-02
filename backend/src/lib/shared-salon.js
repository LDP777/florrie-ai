import { createHash, randomBytes } from 'node:crypto';
import { z } from 'zod';

export const SALON_SHARING_SCOPE = 'availability_and_resources';
const shortText = max => z.string().trim().min(1).max(max);
const uuid = z.uuid();
const name = shortText(100);
const address = z.string().trim().max(500).default('');
const displayName = shortText(80);
const token = z.string().regex(/^[a-f0-9]{64}$/, 'This invitation link is invalid.');
const localTime = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/, 'Enter a date and time.').refine(value => {
  const canonical = value.length === 16 ? `${value}:00` : value;
  const date = new Date(`${canonical}Z`);
  return Number.isFinite(+date) && date.toISOString().slice(0,19) === canonical;
}, 'Enter a valid date and time.');
const date = z.iso.date();
const resource = { name: shortText(80), kind: z.enum(['room','chair','other']) };
export const salonSchemas = {
  id: uuid,
  create: z.object({ name, address, display_name: displayName, share_busy: z.boolean().default(false) }).strict(),
  edit: z.object({ name, address }).strict(),
  sharing: z.object({ display_name: displayName, share_busy: z.boolean() }).strict(),
  invite: z.object({ invitee_email: z.email().trim().max(254).transform(value => value.toLowerCase()) }).strict(),
  preview: z.object({ token }).strict(),
  accept: z.object({ token, display_name: displayName, share_busy: z.boolean(), accept_scope: z.literal(SALON_SHARING_SCOPE) }).strict(),
  resourceCreate: z.object(resource).strict(),
  resourceEdit: z.object({ ...resource, active: z.boolean() }).strict(),
  reserve: z.object({ resource_id: uuid, starts_at: localTime, ends_at: localTime, request_key: uuid }).strict(),
  range: z.object({ from_date: date, to_date: date }).strict().refine(value => {
    const days = (Date.parse(value.to_date) - Date.parse(value.from_date)) / 86400000;
    return days > 0 && days <= 14;
  }, 'Choose a range of one to fourteen days.'),
};

export function newSalonInvitation() {
  const token = randomBytes(32).toString('hex');
  return { token, token_hash: hashSalonInvitation(token) };
}
export function hashSalonInvitation(token) {
  return createHash('sha256').update(token).digest('hex');
}

const failures = {
  SALON_INVITE_INVALID: [410, 'This invitation has expired, was used or belongs to another email. Ask the salon coordinator for a new link.'],
  SALON_ACCESS_DENIED: [403, 'Your access to this shared salon has ended.'],
  SALON_NOT_FOUND: [403, 'This shared salon is no longer available to your account.'],
  SALON_OWNER_REQUIRED: [403, 'The salon coordinator manages this setting.'],
  SALON_ALREADY_MEMBER: [409, 'You already belong to this shared salon.'],
  SALON_CONSENT_REQUIRED: [400, 'Review and accept the shared salon permissions first.'],
  SALON_OWNER_CLOSE_REQUIRED: [400, 'Close the shared salon to end your coordinator membership.'],
  SALON_RESOURCE_NOT_FOUND: [400, 'This resource is no longer available. Refresh and choose another.'],
  SALON_RESOURCE_IN_USE: [409, 'Cancel the upcoming reservations for this resource before making it inactive.'],
  SALON_RESERVATION_TIME: [400, 'Choose a valid time range of up to 24 hours. Times use the salon time zone.'],
  SALON_RESERVATION_PAST: [400, 'Choose a start time in the future.'],
  SALON_REQUEST_CHANGED: [409, 'That reservation request has changed. Refresh before trying again.'],
  SALON_MEMBER_NOT_FOUND: [400, 'This artist has already left the shared salon.'],
  SALON_LIMIT: [400, 'This shared salon has reached its limit. Remove unused invitations or memberships first.'],
  SALON_DATE_RANGE: [400, 'Choose a range of one to fourteen days.'],
};

export function salonFailure(error) {
  if (failures[error?.message]) {
    const [status, message] = failures[error.message];
    return { status, code: error.message, error: message };
  }
  if (error?.code === '23P01') return { status:409, code:'SALON_RESOURCE_CONFLICT', error:'Someone has reserved this resource for that time. Refresh and choose another slot.' };
  if (error?.code === '23505') return { status:409, code:'SALON_DUPLICATE', error:'That name or request already exists. Refresh and check before trying again.' };
  if (['42883','42P01','PGRST202'].includes(error?.code)) return { status:503, code:'SALON_UNAVAILABLE', error:'Shared salons are not available yet. Please try again later.' };
  return { status:500, code:'SALON_FAILED', error:'Could not complete this shared salon request. Your unsaved details are still here.' };
}

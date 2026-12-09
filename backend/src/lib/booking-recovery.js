import { exactEmailPattern } from './booking-identity.js';
import { nowInSalonWall } from './free-slots.js';

// Caller must pass the address proven by requireBookingIdentity. Never match
// social handles, dates, names or a client id supplied in a message.
export async function verifiedBookings(db, slug, email) {
  const { data: salon, error } = await db.from('beauticians').select('id, business_name, timezone')
    .eq('booking_slug', slug).maybeSingle();
  if (error) throw new Error('Salon lookup unavailable');
  if (!salon) return null;
  const { data, error: lookupError } = await db.from('appointments')
    .select('client_email, management_token, starts_at, treatments(name), clients(beautician_id,email,deleted_at)')
    .eq('beautician_id', salon.id)
    .ilike('client_email', exactEmailPattern(email))
    .in('status', ['confirmed', 'pending'])
    .gte('starts_at', nowInSalonWall(salon.timezone || 'Europe/London').toISOString())
    .order('starts_at');
  if (lookupError) throw new Error('Booking lookup unavailable');
  const matches = value => value?.trim().toLowerCase() === email;
  return {
    salon: salon.business_name,
    bookings: data.filter(a => a.management_token && matches(a.client_email) &&
      a.clients?.beautician_id === salon.id && !a.clients.deleted_at &&
      (!a.clients.email || matches(a.clients.email))).map(a => ({
        token: a.management_token, startsAt: a.starts_at, treatment: a.treatments?.name || 'Appointment',
      })),
  };
}

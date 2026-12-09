import { beforeEach, describe, expect, it, vi } from 'vitest';

const fixture = vi.hoisted(() => ({ messages: [], appointments: [], selects: [], personal: [] }));
function from(table) {
  const filters = [];
  const query = {
    select(spec) { fixture.selects.push({ table, spec }); return query; },
    eq(key, value) { filters.push(row => row[key] === value); return query; },
    in(key, values) { filters.push(row => values.includes(row[key])); return query; },
    gte() { return query; }, lte() { return query; }, gt() { return query; },
    not() { return query; }, order() { return query; }, limit() { return query; },
    abortSignal() { return query; }, range() { return query; }, is() { return query; }, lt() { return query; },
    then(resolve, reject) {
      const rows = table === 'messages' ? fixture.messages : table === 'appointments' ? fixture.appointments : [];
      const data = rows.filter(row => filters.every(filter => filter(row)));
      return Promise.resolve({ data, count: data.length, error: null }).then(resolve, reject);
    },
  };
  return query;
}
vi.mock('../../src/config.js', () => ({ supabase: { from } }));
vi.mock('../../src/services/gap-fill-engine.js', () => ({ getGapFillSuggestions: async () => [] }));
vi.mock('../../src/services/personal-thoughts.js', () => ({ loadPersonalThoughts: async () => fixture.personal }));
vi.mock('../../src/services/thought-reasoner.js', () => ({ enrichThoughts: (_owner, cards) => ({ cards, thinking: false }) }));
vi.mock('../../src/routes/appointments.js', () => ({ clientNeedsPatchTest: async () => false }));
vi.mock('../../src/lib/booking-preparation.js', () => ({
  readBookingPreparation: async () => ({ patch: { state: 'ready' }, forms: [{ status: 'received', review_required: true }] }),
}));

const { getFlorrieThoughts } = await import('../../src/services/florrie-thinking.js');
const owner = { id: 'fictional-story-salon', timezone: 'Europe/London' };

beforeEach(() => {
  fixture.selects = [];
  fixture.personal = [];
  fixture.appointments = [];
  getFlorrieThoughts.invalidate(owner.id);
  fixture.messages = [{
    id: 'story-follow-up', beautician_id: owner.id, client_id: 'fictional-lead',
    content: 'Can I book that xx', ai_intent: 'general_question', ai_response: null,
    channel: 'instagram', escalated: true, escalated_reason: 'story_context:unavailable', resolved: false,
    created_at: new Date().toISOString(), clients: { id: 'fictional-lead', first_name: 'Nora' },
  }];
});

describe('Florrie thinks shows what work actually exists', () => {
  it.each([null, undefined, '', '   '])('asks for a reply when the held story question has no usable draft (%s)', async draft => {
    fixture.messages[0].ai_response = draft;
    const result = await getFlorrieThoughts(owner);
    expect(result.partial).toBe(false);
    expect(result.cards).toHaveLength(1);
    expect(result.cards[0]).toMatchObject({ type: 'lead', link_to: '/inbox?client=fictional-lead' });
    expect(result.cards[0].headline).toBe('Reply to Nora');
    expect(result.cards[0].summary).toMatch(/Needs your reply\.$/);
    expect(result.cards[0].summary).not.toContain('Reply ready');
    expect(fixture.selects.find(row => row.table === 'messages').spec).toContain('ai_response');
  });

  it('offers review only when a saved nonblank reply exists', async () => {
    fixture.messages[0].ai_response = 'Could you tell me which treatment you mean?';
    const { cards } = await getFlorrieThoughts(owner);
    expect(cards[0].summary).toMatch(/Reply ready for your OK\.$/);
    expect(cards[0].headline).toBe('Review reply to Nora');
  });

  it('labels an older booking enquiry with the receipt time without inventing a requested slot', async () => {
    fixture.messages[0].ai_intent = 'booking_request';
    fixture.messages[0].created_at = new Date(Date.now() - 2 * 86400000).toISOString();
    fixture.messages[0].clients.instagram_username = 'example_handle';
    const { cards } = await getFlorrieThoughts(owner);
    expect(cards[0].headline).toBe('Reply to @example_handle');
    expect(cards[0].summary).toMatch(/^Booking enquiry from @example_handle, received /);
    expect(cards[0].detail).toMatch(/^Booking enquiry received /);
    expect(cards[0].evidence.label).toMatch(/^Message received /);
    expect(cards[0].summary).not.toContain('asked to book');
  });

  it.each([['confirmed', 0, true], ['pending', 0, false], ['confirmed', 9, false]])(
    'shows the salon time and only offers the single visit when eligible (%s, +%i days)',
    async (status, days, eligible) => {
      vi.useFakeTimers({ toFake: ['Date'] });
      try {
        vi.setSystemTime(new Date('2026-07-06T07:00:00Z'));
        const date = days ? '2026-07-15' : '2026-07-06';
        fixture.messages = [];
        fixture.appointments = [{
          id:'appointment', beautician_id:owner.id, client_id:'client', clients:{first_name:'Ada'},
          starts_at: date + 'T11:00:00+00:00', status, price_cents:0, treatments:{name:'Brow tint',price_cents:2000},
        }];
        const {cards} = await getFlorrieThoughts(owner);
        const care = cards.find(c => c.type === 'patch_test');
        expect(care.headline).toBe('Read Ada’s answers');
        expect(care.time_label).toBe(days ? 'Wed 15 Jul' : '11am');
        expect(care.visit).toEqual(eligible ? {id:'appointment',client:'client',reviewForm:true} : null);
        expect(cards.find(c => c.type === 'set_price')).toMatchObject({
          headline:'Add a price for Ada', time_label:care.time_label,
          link_to:`/calendar/week?date=${date}&appt=appointment`,
        });
      } finally { vi.useRealTimers(); }
    },
  );
});


describe('Today receives candidates before the display limit', () => {
  it('keeps the installed three-card feed, with no second source read or expired ideas on Today', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      fixture.personal = ['holiday', 'break', 'regular', 'busy'].map((id, i) => ({
        id, type: 'personal_rhythm', urgency: 40 - i, priority_band: 2,
        expires_frame: 'utc', expires_at: new Date(Date.now() + (i === 0 ? 500 : 60000)).toISOString(),
      }));
      const legacy = await getFlorrieThoughts(owner);
      expect(legacy.count).toBe(3);
      expect(legacy).not.toHaveProperty('surface');
      const reads = fixture.selects.length;
      const today = await getFlorrieThoughts(owner, { today: true });
      expect(today.surface).toBe('today');
      expect(today.cards.map(c => c.id)).toEqual(['lead-story-follow-up', 'holiday', 'break', 'regular', 'busy']);
      vi.setSystemTime(Date.now() + 1000);
      const later = await getFlorrieThoughts(owner, { today: true });
      expect(later.count).toBe(4);
      expect(later.cards.some(c => c.id === 'holiday')).toBe(false);
      expect(fixture.selects.length).toBe(reads);
      expect((await getFlorrieThoughts(owner)).count).toBe(3);
    } finally {
      vi.useRealTimers();
    }
  });
});

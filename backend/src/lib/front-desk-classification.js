import { z } from 'zod';

const intents = ['booking_request', 'price_enquiry', 'availability_check', 'reschedule',
  'cancellation', 'general_question', 'booking_lookup', 'greeting', 'review_thanks', 'complaint', 'unknown'];
const decisions = ['service', 'social', 'uncertain'];
const object = (properties, required = Object.keys(properties)) =>
  ({ type: 'object', additionalProperties: false, properties, required });
const optionalDetail = { type: ['string', 'null'] };

// Keep the schema static. Provider schema caches must never contain salon or client text.
export const classificationFormat = {
  type: 'json_schema',
  schema: object({
    intent: { type: 'string', enum: intents },
    confidence: { type: 'number' },
    participation: object({ decision: { type: 'string', enum: decisions }, evidence: { type: 'string' } }),
    extracted: object({ treatment: optionalDetail, replacement: optionalDetail, date: optionalDetail, time: optionalDetail }, []),
  }),
};

// Give the model a way to point at the customer's exact words without having to
// reproduce emoji, punctuation or spelling. Only the latest turn has references.
export function messagePassages(message) {
  const parts = [];
  for (const { segment } of new Intl.Segmenter('en-GB', { granularity: 'sentence' }).segment(message)) {
    const chars = Array.from(segment.trim());
    for (let i = 0; i < chars.length; i += 200) {
      const text = chars.slice(i, i + 200).join('').trim();
      if (text) parts.push(text);
    }
  }
  return Object.fromEntries(parts.map((text, index) => ['#' + (index + 1), text]));
}

const detail = max => z.string().max(max).nullish();
const result = z.object({
  intent: z.enum(intents),
  confidence: z.number().min(0).max(1),
  participation: z.object({ decision: z.enum(decisions), evidence: z.string().max(500) }).optional(),
  extracted: z.object({ treatment: detail(200), replacement: detail(200), date: detail(50), time: detail(50) }).nullish(),
});

export function readClassification(response, passages) {
  if (response?.stop_reason && response.stop_reason !== 'end_turn') return null;
  const blocks = response?.content?.filter(b => (!b.type || b.type === 'text') && typeof b.text === 'string');
  if (blocks?.length !== 1) return null;
  let raw;
  try { raw = JSON.parse(blocks[0].text.trim().replace(/^```(?:json)?\s*|\s*```$/gi, '')); }
  catch { return null; }
  const parsed = result.safeParse(raw);
  if (!parsed.success) return null;
  const { intent, confidence, participation, extracted } = parsed.data;
  if (participation) {
    const ref = participation.evidence.trim();
    if (/^#\d+$/.test(ref)) {
      if (!Object.hasOwn(passages, ref)) return null;
      participation.evidence = passages[ref];
    }
  }
  // A literal quote and a resolved reference both still pass the existing
  // latest-message, social, injection, confidence and active-question checks.
  return { intent, confidence, participation,
    extracted: Object.fromEntries(Object.entries(extracted || {}).filter(([, value]) => value != null)) };
}

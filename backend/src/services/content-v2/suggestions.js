import { checkFacts, mediaPhotoIds, shareableReview } from './facts.js';
import { planPosts, plusDay } from './planner.js';
import { clock, dayMonth, weekday } from './state.js';

// Offer only actions the same planner can turn into a draft. Return no client,
// review text, contact details, private image URLs or earnings in the idea list.
export function suggestionsFor(ctx) {
  const ideas = [];
  const recent = ctx.posts.filter(p => !p.deleted_at && (p.status !== 'posted'
    || Date.parse(p.posted_at) >= +ctx.now - 30 * 86400000));
  function eligible(request) {
    const post = planPosts(request, ctx).drafts[0];
    if (!post || checkFacts(post, ctx).facts.some(f => f.status === 'block')) return null;
    return post;
  }
  const covered = new Set(recent.map(p => p.purpose?.day));
  const days = [...new Set(ctx.gaps.map(g => g.date))].sort();
  for (const day of days) {
    if (covered.has(day) || day < plusDay(ctx.wallDay, 2) || day > plusDay(ctx.wallDay, 10)) continue;
    const post = eligible({ type: 'fill_gap', day });
    const free = post?.claims.find(c => c.kind === 'free_from');
    if (!free) continue;
    const start = String(Math.floor(free.minutes / 60)).padStart(2, '0') + ':' + String(free.minutes % 60).padStart(2, '0');
    const gap = ctx.gaps.find(g => g.date === day && g.start <= start && g.end > start);
    if (!gap) continue;
    const names = free.treatment_ids.map(id => ctx.treatments.find(t => t.id === id)?.name).filter(Boolean);
    const request = { type: 'fill_gap', day, starts_at: day+'T'+start+':00', ends_at: day+'T'+gap.end+':00' };
    if (!eligible(request)) continue;
    ideas.push({ id: 'gap-'+day, kind: 'gap', label: 'From your diary',
      title: 'Fill '+weekday(day)+' at '+clock(free.minutes),
      detail: dayMonth(day)+' has room for '+names.join(' or ')+'.',
      cover: clock(free.minutes), sub: weekday(day)+' '+dayMonth(day), request });
    break;
  }

  const count = ctx.returningCount;
  const thanked = recent.some(p => p.purpose?.type === 'thank_you' &&
    (p.status==='posted' || p.claims?.some(c=>c.kind==='returning' && c.count===count)));
  if (Number.isSafeInteger(count) && count >= 2 && !thanked) {
    const number = count.toLocaleString('en-GB');
    ideas.push({ id: 'returning-'+count, kind: 'thanks', label: 'From Milestones',
      title: 'Thank your regulars', detail: number+' clients have visited more than once. Make a card and caption to thank them.',
      cover: number, sub: 'clients have come back', request: { type: 'thank_you', returning_count: count } });
  }

  const work = eligible({ type:'show_work' });
  const photo = work && mediaPhotoIds(work)[0];
  if (photo && !recent.some(p => mediaPhotoIds(p).includes(photo))) {
    ideas.push({ id: 'work-'+photo, kind: 'work', label: 'From your photos', title: work.purpose.title,
      detail: 'This photo is cleared for Instagram. Florrie can write the caption using your treatment details.',
      cover: 'Your work', sub: work.purpose.label, request: { type:'show_work', photo_ids:[photo] } });
  }
  const used = (kind, key) => new Set(recent.flatMap(p => (p.claims || []).filter(c => c.kind===kind).map(c => c[key])));
  const quoted = used('quote','review_id');
  const review = ctx.reviews.find(r => !quoted.has(r.id) && shareableReview(r,ctx));
  if (review) {
    const request={type:'review',review_id:review.id};
    if (eligible(request)) ideas.push({id:'review-'+review.id,kind:'review',label:'From Reviews',
      title:'Share a client’s kind words',detail:'You have permission to share this review. Check the quote and caption before it goes out.',
      cover:'Kind words',sub:'A client review',request});
  }
  const promoted = used('offer','promo_code_id');
  for (const offer of ctx.offers) {
    if (promoted.has(offer.id)) continue;
    const request={type:'offer',promo_code_id:offer.id};
    const draft=eligible(request);
    if (!draft) continue;
    ideas.push({id:'offer-'+offer.id,kind:'offer',label:'From your offers',title:draft.purpose.title,
      detail:'Use the price, dates and code from your current offer.',cover:'An offer',sub:draft.purpose.title,request});
    break;
  }
  return ideas;
}

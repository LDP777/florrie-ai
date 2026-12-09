// Shared catalogue keeps search, recent links and category navigation in sync.
export const MORE_CATEGORIES = [
  { id: 'appointments', label: 'Appointments', desc: 'Plan your diary and close your day', matIcon: 'calendar_month', items: [
    { path: '/calendar/week',  label: 'Calendar',         matIcon: 'calendar_month',         desc: 'Your week and days'           },
    { path: '/waitlist-pro',   label: 'Waitlist',         matIcon: 'history',                desc: 'Manage waiting clients'       },
    { path: '/hours',          label: 'Hours & time off', matIcon: 'beach_access',         desc: 'Usual week, extra hours and time off'        , keywords: 'opening hours availability vacation' },
    { path: '/cancellations', label: 'Cancellations',    matIcon: 'event_busy',  desc: 'No-shows and late cancels' },
    { path: '/end-of-day',     label: 'End of Day',       matIcon: 'nightlight',             desc: 'Cash-up and close'            },
    { path: '/notifications',  label: 'Notifications',    matIcon: 'notifications',          desc: 'Alerts and reminders'         },
  ] },
  { id: 'care', label: 'Client care', desc: 'Profiles, forms and treatment checks', matIcon: 'verified_user', items: [
    { path: '/clients',        label: 'Clients',          matIcon: 'people',                 desc: 'All client profiles'          },
    { path: '/compliance',          label: 'Client checks',      matIcon: 'verified_user', desc: 'Review patch tests, forms and consent'     , keywords: 'guardian protection safety compliance' },
    { path: '/consultation-forms',  label: 'Consultation forms',  matIcon: 'assignment',    desc: 'Build and send intake and consent forms'    , keywords: 'form builder consultation questionnaire medical history' },
    { path: '/patch-tests',         label: 'Patch tests',   matIcon: 'vaccines',      desc: 'Record tests and review due dates'      , keywords: 'allergy reaction protection safety compliance' },
    { path: '/photo-consent',       label: 'Photo consent', matIcon: 'photo_camera',  desc: 'Record permission for client photos'    , keywords: 'photographs before after protection compliance' },
    { path: '/aftercare',      label: 'Aftercare',       matIcon: 'self_care',            desc: 'Manage post-treatment guidance',       gate: 'aftercare' , keywords: 'follow up treatment instructions' },
    { path: '/import',         label: 'Import clients',          matIcon: 'upload',          desc: 'Bring your client list across' , keywords: 'upload csv spreadsheet' },
  ] },
  { id: 'messages', label: 'Messages', desc: 'Conversations and sending preferences', matIcon: 'forum', items: [
    { path: '/inbox',          label: 'Inbox',            matIcon: 'forum',                  desc: 'Every client message'         },
    { path: '/outbox',         label: 'Drafts & approvals',           matIcon: 'outbox',                 desc: 'Review messages before they send'    , keywords: 'outbox pending yes no' },
    { path: '/connections', label: 'Message connections', matIcon: 'mail', desc: 'Connect and check Instagram, WhatsApp and email', keywords: 'instagram whatsapp templates gmail outlook hotmail inbox connect setup test' },
    { path: '/sms',                label: 'SMS',               matIcon: 'sms',             desc: 'Text reminders and replies', keywords: 'delivery receipts failed WhatsApp', gate: 'sms' },
  ] },
  { id: 'services', label: 'Services & sales', desc: 'Treatments, extras and client offers', matIcon: 'spa', items: [
    { path: '/treatments',     label: 'Treatments',      matIcon: 'spa',                  desc: 'Services and prices'           },
    { path: '/addons',         label: 'Add-ons',         matIcon: 'add_circle',           desc: 'Bolt-on extras'                },
    { path: '/price-list',     label: 'Price List',      matIcon: 'format_list_bulleted', desc: 'Printable prices and booking link'     },
    { path: '/packages',      label: 'Training courses',         matIcon: 'school',       desc: 'Sell courses and masterclasses' , keywords: 'training packages education' },
    { path: '/memberships',    label: 'Memberships',     matIcon: 'card_membership', desc: 'Client plans and recurring payments'       },
    { path: '/vouchers',      label: 'Vouchers',         matIcon: 'card_giftcard', desc: 'Sell, send and track gift vouchers'           },
    { path: '/promos',        label: 'Promo Codes',      matIcon: 'local_offer', desc: 'Discount codes'            },
    { path: '/loyalty',        label: 'Loyalty',         matIcon: 'loyalty',         desc: 'Points and rewards',            gate: 'loyalty' },
  ] },
  { id: 'money', label: 'Money & reports', desc: 'Income, expenses and performance', matIcon: 'payments', items: [
    { path: '/money',          label: 'Money',            matIcon: 'account_balance_wallet', desc: 'Income and revenue dashboard'            },
    { path: '/insights', label: 'Florrie’s brief', matIcon: 'auto_awesome', desc: 'Insights, learning and background work', keywords: 'agents intelligence thinks does voice' },
    { path: '/week-review', label: 'Your week', matIcon: 'auto_awesome', desc: 'What Florrie booked, what came in and who needs you', keywords: 'weekly summary report time saved gaps replies impact review' },
    { path: '/milestones', label: 'Milestones', matIcon: 'star', desc: 'Client firsts, personal bests and cards to share', keywords: 'progress achievements records goals wins celebrate returning visits' },
    { path: '/analytics',     label: 'Analytics',        matIcon: 'analytics',   desc: 'Performance and reports'   },
    { path: '/expenses',      label: 'Expenses',         matIcon: 'receipt_long', desc: 'Track outgoings'          },
    { path: '/deposits',      label: 'Deposits',         matIcon: 'savings',     desc: 'Held payments'             },
  ] },
  { id: 'marketing', label: 'Marketing', desc: 'Content, campaigns and returning clients', matIcon: 'campaign', items: [
    { path: '/content',     label: 'Content studio', matIcon: 'auto_fix_high', desc: 'Plan posts around your salon’s goals',    gate: 'content_autopilot' , keywords: 'social media instagram posts' },
    { path: '/campaigns',   label: 'Campaigns',         matIcon: 'mail',          desc: 'Email and SMS blasts',      gate: 'campaigns' },
    { path: '/rebook',      label: 'Rebook',            matIcon: 'replay',        desc: 'Bring clients back'         },
    { path: '/reviews',        label: 'Reviews & feedback',        matIcon: 'reviews',         desc: 'Google review link and client feedback'         , keywords: 'google feedback reputation testimonials' },
  ] },
  { id: 'team', label: 'Team & locations', desc: 'For salons working with others', matIcon: 'group', items: [
    { path: '/salon', label: 'Shared salon', matIcon: 'group', desc: 'Invite artists and share rooms or chairs', keywords: 'independent artist salon chair room resource sharing invitation busy availability' },
    { path: '/team',              label: 'Team members',            matIcon: 'group',              desc: 'Manage staff profiles',    gate: 'team_management' , keywords: 'people staff' },
    { path: '/rota',              label: 'Staff rota',      matIcon: 'calendar_view_week', desc: 'Plan your weekly staff schedule',   gate: 'staff_rota' , keywords: 'team availability' },
    { path: '/locations',         label: 'Locations',  matIcon: 'location_city',      desc: 'Saved location names and addresses', gate: 'multi_location' , keywords: 'multi-location branch' },
  ] },
  { id: 'setup', label: 'Business setup', desc: 'Booking, automation and preferences', matIcon: 'settings', items: [
    { path: '/updates',            label: 'What’s new',        matIcon: 'auto_awesome',    desc: 'Recent additions and improvements', keywords: 'updates changes added release history new features' },
    { path: '/setup',              label: 'Setup guide',       matIcon: 'checklist',       desc: 'Your launch checklist and next step'        },
    { path: '/settings',           label: 'Settings',          matIcon: 'settings',        desc: 'Booking rules, reply controls and preferences', keywords: 'instagram connections channels notifications ai tone voice account' },
    { path: '/portal',             label: 'Booking page',      matIcon: 'open_in_browser', desc: 'Manage your public booking link'       , keywords: 'portal online bookings' },
    { path: '/automations',        label: 'Automations',       matIcon: 'bolt',            desc: 'Appointment follow-up sequences'        },
    { path: '/knowledge',          label: 'Florrie’s knowledge', matIcon: 'menu_book',     desc: 'Teach answers and practise client questions' , keywords: 'knowledge train teach answers questions business information ai' },
    { path: '/pricing',            label: 'Plans & billing',             matIcon: 'workspace_premium', desc: 'Manage your subscription'     , keywords: 'pricing subscription account' },
  ] },
];

export function getVisibleCategories(nativeIOS = false) {
  return MORE_CATEGORIES.map(category => ({
    ...category,
    items: category.items.filter(item => !nativeIOS || item.path !== '/pricing'),
  })).filter(category => category.items.length);
}

export function searchCategories(categories, query) {
  const terms = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  if (!terms.length) return categories;
  return categories.map(category => ({
    ...category,
    items: category.items.filter(item => {
      const text = `${category.label} ${item.label} ${item.desc} ${item.keywords || ''} ${item.path}`.toLocaleLowerCase();
      return terms.every(term => text.includes(term));
    }),
  })).filter(category => category.items.length);
}

export const RECENT_KEY = 'florrie_recent_pages';
export function readRecentPages(categories, storage) {
  try {
    storage ??= globalThis.localStorage;
    const saved = JSON.parse(storage.getItem(RECENT_KEY) || '[]');
    if (!Array.isArray(saved)) return [];
    const catalogue = new Map(categories.flatMap(category => category.items).map(item => [item.path, item]));
    const seen = new Set();
    return saved.flatMap(entry => {
      const item = catalogue.get(entry?.path);
      if (!item || seen.has(item.path)) return [];
      seen.add(item.path);
      return [item];
    }).slice(0, 6);
  } catch { return []; }
}

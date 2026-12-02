// Keep this history in the app bundle so each build describes features it has.
// Dates are release dates, not commit-author dates. See docs/app-updates.md.
export const APP_UPDATES = [
  {
    date: '2026-12-02',
    changes: [
      {
        id: 'glass-navigation-and-switches',
        title: 'Smoother navigation and switches',
        description: 'A soft glass highlight follows you between pages. More has new switches for keeping your favourite tools close.',
        to: '/more', linkLabel: 'Open More',
        commits: ['c29531d'],
      },
      {
        id: 'online-gift-vouchers',
        title: 'Sell gift vouchers online',
        description: 'Turn on online sales and share your voucher link. Customers pay by card and choose who receives the voucher email.',
        to: '/vouchers', linkLabel: 'Open vouchers',
        commits: ['5a7750e'],
      },
      {
        id: 'monthly-client-memberships',
        title: 'Offer monthly memberships',
        description: 'Share a signup link for a monthly plan. Clients can check their membership and stop future payments from their private link.',
        to: '/memberships', linkLabel: 'Open memberships',
        commits: ['5a7750e'],
      },
      {
        id: 'automatic-aftercare-cards',
        title: 'Send your aftercare automatically',
        description: 'Write guidance for a treatment, choose when to email it after a completed visit, and see whether it was sent.',
        to: '/aftercare', linkLabel: 'Set up aftercare',
        commits: ['5a7750e'],
      },
      {
        id: 'independent-artist-shared-salon',
        title: 'Share a salon, keep your own business',
        description: 'Invite artists to reserve shared rooms or chairs. Each artist keeps their own clients and money, and chooses whether to share busy times.',
        to: '/salon', linkLabel: 'Open shared salon',
        commits: ['5a7750e'],
      },
      {
        id: 'your-more-tools',
        title: 'Keep your favourite tools close',
        description: 'Customise More with simple switches. Tools you use less stay in Other tools and search, and everything keeps running.',
        to: '/more', linkLabel: 'Customise More',
        commits: ['d9c4815'],
      },
      {
        id: 'gift-voucher-credit',
        title: 'Use part of a gift voucher',
        description: 'Use the amount you need and keep the rest for another visit. Voucher balances and limited-use discount codes have stronger checks when a booking changes.',
        to: '/vouchers', linkLabel: 'Open vouchers',
        commits: ['d9c4815'],
      },
      {
        id: 'more-tools-reliability',
        title: 'Smoother everyday tools',
        description: 'Save care cards and expense budgets, and see corrected cash-up totals. Older photo and notes links now open the tools you already use.',
        to: '/more', linkLabel: 'Explore your tools',
        commits: ['d9c4815'],
      },
    ],
  },
  {
    date: '2026-12-01',
    changes: [
      {
        id: 'reliable-expenses-and-receipts',
        title: 'Expenses that stay up to date',
        description: 'Regular costs appear when due. Save expenses and receipt photos, keep your tax choice on repeats, and see corrected totals for older deposits.',
        to: '/money', linkLabel: 'Open Money',
        commits: ['6373f3d', '19652a4', '0ee8501'],
      },
    ],
  },
  {
    date: '2026-11-29',
    changes: [
      {
        id: 'private-content-photos',
        title: 'Private photos while you prepare',
        description: 'Photos you upload to Content stay private while you draft. Florrie prepares a temporary photo link when you use them in an approved post.',
        to: '/content', linkLabel: 'Open Content',
        commits: ['62810c7'],
      },
      {
        id: 'subscription-charge-notices',
        title: 'Know before your plan renews',
        description: 'Get an email before a planned subscription charge and confirmation when you cancel. Each email has a link to manage your plan.',
        to: '/settings?section=account', linkLabel: 'Open account settings',
        commits: ['62810c7'],
      },
      {
        id: 'account-deletion-progress',
        title: 'Follow your account deletion',
        description: 'Deleting your account closes access straight away. A progress page shows whether cleanup is finished or still needs attention.',
        to: '/settings?section=account', linkLabel: 'Open account settings',
        commits: ['62810c7'],
      },
      {
        id: 'your-ai-permission',
        title: 'Choose when Florrie can use AI',
        description: 'A simple choice lets you allow AI replies, suggestions and content. Change it in Settings whenever you like. Your diary, reminders and manual messages stay available.',
        to: '/settings?section=ai', linkLabel: 'Review AI permission',
        commits: ['40ff846'],
      },
      {
        id: 'personal-salon-onboarding',
        title: 'An easier start with Florrie',
        description: 'See your booking page take shape as you add your salon details. Instagram and WhatsApp have their familiar logos, and optional settings stay out of the way until you need them.',
        to: '/setup', linkLabel: 'Review your setup',
        commits: ['b57c048'],
      },
      {
        id: 'finish-message-setup-yourself',
        title: 'Simpler message connections',
        description: 'Find Instagram and WhatsApp together during setup. Choose your WhatsApp number in the same screen, retry unfinished Instagram setup, and check that an enquiry reaches Inbox.',
        to: '/connections', linkLabel: 'View connections',
        commits: ['b14347a'],
      },
    ],
  },
  {
    date: '2026-11-28',
    changes: [
      {
        id: 'clearer-connection-setup',
        title: 'Know when your connections are ready',
        description: 'See whether Instagram and text reminders are ready or awaiting approval. Florrie handles the SMS setup, with a phone test when it is ready.',
        to: '/connections', linkLabel: 'View connections',
        commits: ['1125513'],
      },
    ],
  },
  {
    date: '2026-11-24',
    changes: [
      {
        id: 'reminder-sms-backup',
        title: 'Text backup for appointment reminders',
        description: 'If WhatsApp cannot deliver a reminder, Florrie can send it by text. Delivery problems appear in your activity, with a link to the client’s conversation.',
        to: '/inbox', linkLabel: 'Open Inbox',
        commits: ['33dd3bf'],
      },
      {
        id: 'pulse-figures-in-view',
        title: 'Your money figures, out in the open',
        description: 'Pulse now shows your income breakdown, seven-day chart, last week’s totals and year so far without opening a hidden section.',
        to: '/money', linkLabel: 'Open Pulse',
        commits: ['31e7424'],
      },
      {
        id: 'reminders-independent-of-replies',
        title: 'Pause replies, keep your reminders',
        description: 'Your chosen patch-test and pre-appointment reminders keep running when you pause Florrie’s replies. Each reminder still follows your settings.',
        to: '/settings', linkLabel: 'Open Settings',
        commits: ['45d4bc9'],
      },
      {
        id: 'training-booking-notifications',
        title: 'A separate alert for training bookings',
        description: 'Get an iPhone notification when a course place is confirmed. Tap it to see the student, chosen date and payment status. Training alerts have their own switch in Settings.',
        to: '/packages', linkLabel: 'Open your courses',
        commits: ['353847c'],
      },
      {
        id: 'clearer-training-booking',
        title: 'A simpler training booking page',
        description: 'Clearer date choices, an upfront deposit and a shorter booking form. Students can still read your full course details and add questions before booking.',
        to: '/courses', linkLabel: 'Open your courses',
        commits: ['8b47ea3'],
      },
      {
        id: 'public-training-links',
        title: 'Course links open straight to your dates',
        description: 'Students can view your courses and choose a training date without signing in or setting up a salon account.',
        to: '/courses', linkLabel: 'Open your courses',
        commits: ['59936a1'],
      },
      {
        id: 'full-training-descriptions',
        title: 'Room for your full course details',
        description: 'Write or paste longer training descriptions without the old text limit. Students can open the full outline, with your paragraphs and lists kept intact.',
        to: '/courses', linkLabel: 'Edit your courses',
        commits: ['366d013'],
      },
    ],
  },
  {
    date: '2026-11-23',
    changes: [
      {
        id: 'google-review-requests-after-visits',
        title: 'Ask for Google reviews after a visit',
        description: 'Add your Google review link, then choose automatic requests or approve each one. Clients can also leave a review from their completed booking.',
        to: '/reviews', linkLabel: 'Set up reviews',
        commits: ['2a82086'],
      },
    ],
  },
  {
    date: '2026-11-22',
    changes: [
      {
        id: 'money-monthly-diary',
        title: 'Clearer income and recent payments',
        description: 'Compare income with the same dates last month and see your latest payments. Payments recorded on completion can be marked unpaid in Income.',
        to: '/money', linkLabel: 'Open Money',
        commits: ['8c809ee', '1c03bf8'],
      },
      {
        id: 'hours-for-specific-dates',
        title: 'Work extra hours on selected dates',
        description: 'Choose a day in your calendar and tap Hours for this day, or set hours for several dates together. Your usual week stays the same.',
        to: '/hours', linkLabel: 'Set your hours',
        commits: ['81b3578'],
      },
      {
        id: 'time-off-editing',
        title: 'Keep your time off easy to manage',
        description: 'Usual hours, specific dates and time off now share one page. Tap a saved block to read its note, change it or remove it.',
        to: '/hours?tab=off', linkLabel: 'View time off',
        commits: ['81b3578'],
      },
    ],
  },
  {
    date: '2026-11-21',
    changes: [
      {
        id: 'iphone-startup',
        title: 'An iPhone startup fix',
        description: 'Fixed a crash when opening Florrie after an iOS update. Install the latest Florrie build to get this fix.',
        commits: ['ec31ad7'],
      },
    ],
  },
  {
    date: '2026-11-18',
    changes: [
      {
        id: 'money-receipts',
        title: 'See what’s been paid',
        description: 'The Income tab shows received payments. You can also record cash, bank transfers or payments taken on a separate card machine.',
        to: '/money?tab=income', linkLabel: 'Open Money',
        commits: ['45f7afd'],
      },
      {
        id: 'content-progress',
        title: 'Know when your content is ready',
        description: 'See Florrie’s progress as it prepares your content, then review the results before sharing.',
        to: '/content', linkLabel: 'Open Content',
        commits: ['62b3126'],
      },
    ],
  },
  {
    date: '2026-11-17',
    changes: [
      {
        id: 'commander-tasks',
        title: 'More useful things to ask Florrie',
        description: 'Check tomorrow’s appointments, plan your week or prepare a rebooking message straight from Ask Florrie.',
        to: '/voice', linkLabel: 'Try Ask Florrie',
        commits: ['cf77572', 'e6d50d9', 'd860236'],
      },
      {
        id: 'thoughtful-suggestions',
        title: 'Suggestions that fit your routine',
        description: 'Florrie can spot patterns in your diary, like taking bank holidays off. You review suggested calendar changes before saving.',
        to: '/today', linkLabel: 'Open Today',
        commits: ['dfa1672', 'afdb107'],
      },
      {
        id: 'appointment-care',
        title: 'Client checks in one place',
        description: 'Open an appointment to see its patch-test and consultation details together, including anything that needs your attention.',
        to: '/calendar', linkLabel: 'Open your calendar',
        commits: ['12090f8'],
      },
      {
        id: 'tax-summary',
        title: 'A simpler tax summary',
        description: 'See your income, expenses and estimated tax first. Open the breakdown when you want more detail.',
        to: '/money?tab=tax', linkLabel: 'View Tax',
        commits: ['b109547'],
      },
    ],
  },
  {
    date: '2026-11-16',
    changes: [
      {
        id: 'cancellation-payment-status',
        title: 'Check a cancellation fee',
        description: 'Money shows whether a cancellation fee was collected, is still pending or needs your attention.',
        to: '/money?tab=income', linkLabel: 'View payments',
        commits: ['45ed7aa', 'ecf5436'],
      },
      {
        id: 'inbox-handover',
        title: 'Know when Florrie needs you',
        description: 'The Inbox explains why a conversation was handed over, so you can see what needs your help.',
        to: '/inbox', linkLabel: 'Open Inbox',
        commits: ['cc8ffc3', '0280baa'],
      },
      {
        id: 'salon-campaigns',
        title: 'Content built around your salon',
        description: 'Prepare a campaign around your diary and goals, then review the posts before sharing them.',
        to: '/content', linkLabel: 'Plan your content',
        commits: ['a978eb3', 'bf47081'],
      },
    ],
  },
  {
    date: '2026-11-14',
    changes: [
      {
        id: 'privacy-eye',
        title: 'Show the app with more privacy',
        description: 'Tap the eye to hide client details and prices while you show someone the app. Payment status stays visible.',
        commits: ['61d562a', '0d08c9c'],
      },
      {
        id: 'personal-blocks',
        title: 'Edit your personal time',
        description: 'Tap a personal block in your calendar to read its note, change the time or remove it.',
        to: '/calendar', linkLabel: 'Open your calendar',
        commits: ['79586fd'],
      },
      {
        id: 'training-dates',
        title: 'Let students choose a training date',
        description: 'Offer several training dates and let students pick from the days you’ve set aside.',
        to: '/packages', linkLabel: 'View training',
        commits: ['0e02c2d', 'e3be0ab'],
      },
    ],
  },
];

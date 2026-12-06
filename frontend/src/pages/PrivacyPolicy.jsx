import { useEffect } from 'react';

/** Public privacy notice. Keep provider and retention statements tied to the service. */
export default function PrivacyPolicy() {
  // The public page can mount after the browser has tried to find the anchor.
  useEffect(() => {
    if (window.location.hash === '#google-reviews') document.getElementById('google-reviews')?.scrollIntoView();
  }, []);
  return (
    <div style={s.container}>
      <article style={s.article}>
        <h1 style={s.h1}>Privacy Policy</h1>
        <p style={s.meta}>Last updated 5 December 2026</p>

        <section style={s.section}>
          <h2 style={s.h2}>Who we are</h2>
          <p style={s.p}><strong>FLORRIE.AI LTD</strong> provides Florrie, a booking and business management service for beauty professionals. Our company number is 17141774 and our registered office is 89 Pitcroft Avenue, Reading, United Kingdom, RG6 1NN.</p>
          <p style={s.p}>We are responsible for the account, billing and support information we use to run Florrie. Your salon decides how it uses its client records and treatment information; we process those records on its behalf. Contact your salon about its treatment records, or contact us at <a href="mailto:hello@florrie.ai" style={s.link}>hello@florrie.ai</a> for help with Florrie data.</p>
        </section>

        <section style={s.section}>
          <h2 style={s.h2}>Information Florrie handles</h2>
          <p style={s.p}>The information depends on which features and connections your salon uses. It comes from you, your salon, and services the salon connects.</p>
          <ul style={s.list}>
            <li>Names, contact details, business details, account identifiers and preferences.</li>
            <li>Bookings, attendance, treatment history, notes, patch-test records and consultation answers, including health information and signatures supplied for treatment preparation.</li>
            <li>Message content, attachments, sender and recipient identifiers, timestamps and delivery information from connected Instagram, WhatsApp, SMS and email channels.</li>
            <li>Photos, captions, content drafts, publishing instructions and the identifiers of published posts.</li>
            <li>Voice commands and transcripts. Older versions of the app may also send audio to Florrie. For incoming WhatsApp voice notes, Florrie records that a note arrived and leaves the recording in WhatsApp.</li>
            <li>AI-generated drafts, client context, action records, corrections and writing-style preferences used within the salon’s account.</li>
            <li>Payment amounts, status and provider references. Stripe handles card details; Florrie does not store full card numbers.</li>
            <li>Connection credentials and technical information needed to authenticate users, operate the service and investigate errors.</li>
          </ul>
        </section>

        <section style={s.section}>
          <h2 style={s.h2}>How and why information is used</h2>
          <p style={s.p}>Florrie uses this information to manage bookings and payments, provide the inbox, prepare for appointments, send updates, draft or publish content, and carry out the salon’s instructions. It also supports account administration, fraud prevention, troubleshooting and service reliability.</p>
          <p style={s.p}>For our own account and billing operations, we use information to provide the service under our contract, meet applicable legal obligations, and pursue our legitimate interests in security and reliability. Where a feature relies on consent, that consent can be withdrawn. The salon is responsible for explaining its basis for processing client information, including the additional requirements for health information.</p>
          <p style={s.p}>We do not sell personal data. Information is shared with the providers needed to deliver the features below, and where legally required. Marketing messages need the relevant permission; providing a phone number for a booking is not permission for unrelated marketing.</p>
        </section>

        <section id="launch-list" style={s.section}>
          <h2 style={s.h2}>Florrie launch mailing list</h2>
          <p style={s.p}>If you join our launch list, we store your email address, any name you provide, the signup date, your permission to receive updates and campaign tags from the link you followed. We use these records to send Florrie launch news and product updates with your consent. We keep this list separate from salon client records.</p>
          <p style={s.p}>Use the unsubscribe link in a mailing, or email <a href="mailto:levi@florrie.ai" style={s.link}>levi@florrie.ai</a> to stop updates or request removal. We retain an unsubscribe record to prevent further mailings unless you ask to rejoin.</p>
        </section>

        <section id="ai" style={s.section}>
          <h2 style={s.h2}>AI replies, voice and personalisation</h2>
          <p style={s.p}>Before sharing salon information with Anthropic, Florrie asks the salon owner to allow AI in the app. The owner can decline or turn sharing off in Settings. We record the choice and notice version. Turning it off stops new AI requests; it does not undo data already processed. Booking, reminders and manual tools remain available.</p>
          <p style={s.p}>Florrie uses Anthropic’s AI services to interpret requests, prepare replies and content, and work with business information. Relevant message text, conversation context, instructions, photos or other information supplied to the feature may be sent to that provider. Your device, browser or keyboard provider may process speech when you dictate. The current version of Ask Florrie sends the words of your request to Florrie. Older app versions may try to upload a recording. The command service rejects these uploads before contacting Anthropic.</p>
          <p style={s.p}>Personalisation is more than anonymous usage statistics. Florrie can build a writing-style profile from the salon’s own messages, keep example phrases, learn from saved corrections and use client context in future replies. These records belong to the salon’s account and are used in its AI instructions; they are not a separate AI model trained for that salon.</p>
          <p style={s.p}>Depending on the salon’s settings, replies may be drafted for review or sent automatically. AI can make mistakes. Clients can ask to speak to the salon, and the salon can review drafts, take over a conversation or change its reply settings. Do not rely on an AI reply as medical advice or confirmation that a treatment is safe.</p>
        </section>

        <section style={s.section}>
          <h2 style={s.h2}>Service providers</h2>
          <ul style={s.list}>
            <li><strong>Supabase:</strong> database, file storage and account authentication.</li>
            <li><strong>Railway and Vercel:</strong> application hosting and delivery.</li>
            <li><strong>Anthropic:</strong> AI processing for the features described above.</li>
            <li><strong>Meta:</strong> Instagram and WhatsApp account connections, messaging and Instagram publishing.</li>
            <li><strong>Bird and The SMS Works:</strong> SMS delivery where enabled. Receiving replies depends on the sending number or sender name.</li>
            <li><strong>Resend:</strong> transactional email delivery, and receiving and replying to email sent to a salon’s Florrie email address when enabled. <strong>Google and Microsoft:</strong> mailbox sign-in, email import and replies when the salon connects its Gmail or Outlook account. Google also provides Business Profile and review data, and publishes approved review replies, when that connection is available and enabled.</li>
            <li><strong>Stripe:</strong> payments, subscriptions and connected payout accounts.</li>
            <li><strong>Apple and Google:</strong> device notifications, sign-in or calendar features where used; your device or browser provider may also process speech recognition.</li>
            <li><strong>Sentry:</strong> error and performance reports used to investigate problems.</li>
            <li><strong>Connected accounting services:</strong> information the salon chooses to exchange with Xero or QuickBooks.</li>
          </ul>
          <p style={s.p}>Some providers process information outside the UK or EEA. Database hosting in one region does not mean all processing stays there. Contact us for details of the providers, processing locations and transfer arrangements relevant to your account.</p>
        </section>

        <section id="instagram" style={s.section}>
          <h2 style={s.h2}>Instagram</h2>
          <p style={s.p}>Connecting a professional Instagram account gives Florrie access to the permissions shown during Meta’s sign-in. We use account identifiers and profile details to connect the right salon, receive and reply to messages in its inbox, and publish content the salon approves or schedules. We store the connection token, conversation records and publishing results needed for these features.</p>
          <p style={s.p}>You can disconnect Instagram in Florrie’s Instagram settings. You can also remove Florrie in Instagram’s Apps and websites settings. Disconnecting stops Florrie using that connection; it does not automatically erase existing messages, bookings or learned context.</p>
          <p style={s.p}>To request removal of Instagram-derived data, use Instagram’s data-deletion option when removing the app, or email <a href="mailto:hello@florrie.ai" style={s.link}>hello@florrie.ai</a> with your Instagram username and Florrie account email. A verified request from Meta receives a reference and status link. The request remains pending while we review and remove affected information; it is not marked complete just because the token has been cleared. See <a href="https://api.florrie.ai/api/instagram/privacy/data-deletion" style={s.link}>Instagram data request instructions</a>.</p>
        </section>

        <section id="whatsapp" style={s.section}>
          <h2 style={s.h2}>WhatsApp, SMS and email</h2>
          <p style={s.p}>Connected messaging services exchange client messages, confirmations, reminders and replies on the salon’s behalf. Florrie stores conversation and delivery records for the salon’s inbox and, where used, supplies relevant context to its AI features.</p>
          <p id="sms" style={s.p}>Messages sent from a number that accepts replies support <strong>STOP</strong> to opt out and <strong>HELP</strong> for help. Texts sent from the Florrie sender name cannot receive replies and say so in the message. Use the booking link or contact the salon to change your reminder preferences. Marketing is disabled on that one-way SMS route. Message frequency depends on bookings and conversations; mobile network charges may apply.</p>
        </section>

        <section id="google-reviews" style={s.section}>
          <h2 style={s.h2}>Google reviews</h2>
          <p style={s.p}>A salon can share a review link. Clients choose whether to post their review on Google.</p>
          <p style={s.p}>Where Business Profile connections are available, the salon can sign in to Google and choose a profile. Florrie stores encrypted access credentials and the profile identifier. It reads reviews and replies from Google when you open them. It does not add Google review text to your training notes or marketing posts.</p>
          <p style={s.p}>If you allow AI and ask for a draft, Florrie sends the review text, rating, salon name and writing guidance to Anthropic. You can also write your own reply without AI. Florrie only publishes a reply on Google when you approve it.</p>
          <p style={s.p}>Disconnect reviews in Florrie to remove this salon’s saved review connection. Replies you have published stay on Google. You can also withdraw access in <a href="https://myaccount.google.com/connections" style={s.link}>your Google Account</a>. Check which services share that permission first.</p>
        </section>

        <section id="connected-email" style={s.section}>
          <h2 style={s.h2}>Connected Gmail and Outlook inboxes</h2>
          <p style={s.p}>Where available, you can connect your own mailbox in Message connections. Google or Microsoft asks you to authorise mailbox reading and sending. Florrie stores encrypted access credentials, your mailbox address and provider identifiers. It checks for new inbox messages after connection and stores imported sender details, subject lines, message text and thread identifiers in your salon account. By default, it imports only emails that match existing clients. You can include new enquiries when using a dedicated business inbox. Attachments remain in your email app.</p>
          <p style={s.p}>Email drafts are optional and off by default. If you enable them, Florrie shares imported email text and relevant salon guidance with Anthropic to prepare a suggested answer. You approve each reply before Florrie sends it through your connected mailbox. We do not use connected mailbox data to train a general-purpose AI model or for advertising.</p>
          <p style={s.p}>You can stop drafts or disconnect your mailbox in Message connections. Disconnecting stops syncing and removes Florrie’s saved access credentials. Existing imported conversations remain in your salon account until deleted. You can also revoke Florrie’s permission in your Google or Microsoft account settings. Contact us using the deletion instructions below to request removal of imported data.</p>
          <p style={s.p}>Florrie’s use and transfer of information received from Google APIs follows the <a href="https://developers.google.com/terms/api-services-user-data-policy" style={s.link}>Google API Services User Data Policy</a>, including its Limited Use requirements.</p>
        </section>

        <section id="retention" style={s.section}>
          <h2 style={s.h2}>How long records are kept</h2>
          <p style={s.p}>Client records, conversations, completed consultation forms and saved AI context remain available while the salon uses them in its account, unless removed through a deletion process. A consultation link expiring does not delete a submitted treatment record. Expired, unsubmitted consultation answers are cleared by a scheduled cleanup.</p>
          <p style={s.p}>Retention depends on the purpose of the record, the salon’s instructions, payment-provider requirements and any applicable legal obligation or claim. A deletion request includes review of derived information such as writing examples and client context. Provider records and backups may have separate retention periods; disconnecting an account does not erase every copy immediately.</p>
        </section>

        <section id="delete" style={s.section}>
          <h2 style={s.h2}>Access, correction and deletion</h2>
          <p style={s.p}>To delete your Florrie account, use <strong>Settings → Account → Delete account</strong>, or email us from the address associated with your account. The app shows the progress of its cleanup. A request may need manual review of connected services before it can be completed. See <a href="/data-deletion" style={s.link}>data deletion instructions</a>.</p>
          <p style={s.p}>Clients can ask their salon to correct or delete their records, or contact us for help identifying the right account. We verify the request before disclosing or removing information. We respond to data-rights requests without undue delay, normally within one calendar month. If a lawful extension or exception applies, we explain it and any information that must be retained.</p>
          <p style={s.p}>Depending on the circumstances, you may ask for access, correction, deletion, restriction, portability, or object to processing. You can withdraw consent where we rely on it. Contact <a href="mailto:hello@florrie.ai" style={s.link}>hello@florrie.ai</a>. You can also complain to the <a href="https://ico.org.uk/make-a-complaint/" style={s.link} target="_blank" rel="noopener noreferrer">Information Commissioner’s Office</a>.</p>
        </section>

        <section style={s.section}>
          <h2 style={s.h2}>Security and device storage</h2>
          <p style={s.p}>Florrie uses encrypted connections, authentication and access controls to protect account data. Contact us promptly if you suspect unauthorised access.</p>
          <p style={s.p}>The app uses device storage to keep you signed in and remember settings. Optional product analytics and session recording are disabled. Error and performance reporting helps us investigate failures. Services you visit for payments or account connections have their own privacy and storage notices.</p>
        </section>

        <section style={s.section}>
          <h2 style={s.h2}>Contact and updates</h2>
          <p style={s.p}>Email <a href="mailto:hello@florrie.ai" style={s.link}>hello@florrie.ai</a>, or write to FLORRIE.AI LTD, 89 Pitcroft Avenue, Reading, United Kingdom, RG6 1NN.</p>
          <p style={s.p}>We update this page when our practices change and make material changes available in the app or by email where appropriate.</p>
        </section>
      </article>
    </div>
  );
}

const s = {
  container: {
    padding: '20px 16px 40px',
    maxWidth: 720,
    margin: '0 auto',
    fontFamily: "'Plus Jakarta Sans', -apple-system, sans-serif",
  },
  article: {
    lineHeight: 1.6,
  },
  h1: {
    fontSize: 28,
    fontWeight: 700,
    color: 'var(--text, #241B17)',
    margin: '0 0 8px',
  },
  meta: {
    fontSize: 13,
    color: 'var(--text-muted, #6B5D54)',
    margin: '0 0 32px',
    fontStyle: 'italic',
  },
  section: {
    marginBottom: 32,
  },
  h2: {
    fontSize: 18,
    fontWeight: 600,
    color: 'var(--text, #241B17)',
    margin: '0 0 12px',
  },
  p: {
    fontSize: 15,
    color: 'var(--text-secondary, #574A42)',
    margin: '0 0 12px',
  },
  list: {
    fontSize: 15,
    color: 'var(--text-secondary, #574A42)',
    margin: '12px 0 16px',
    paddingLeft: 24,
  },
  link: {
    color: 'var(--accent, #92405e)',
    textDecoration: 'none',
    fontWeight: 500,
  },
};

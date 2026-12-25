/**
 * BidVision mailing list: Registration Handler
 *
 * Deploy as Web App:
 *   Execute as: Me
 *   Who has access: Anyone
 *
 * Handles two actions:
 *   1. register: records a signup (name, email, base, detected platform) in the Testers sheet,
 *      alerts the owner, and sends the signup one welcome email with the download link.
 *      Signing up is an opt-in to occasional BidVision emails (updates and marketing).
 *   2. download: logs a download click to the Downloads tab (disclosed on /beta and /privacy)
 *
 * Any other action returns { success: false, error: 'Unknown action' }.
 *
 * US commercial email rules (CAN-SPAM): every email to the list carries an unsubscribe route
 * (reply "unsubscribe" or write to hello@) and the sender's postal address. Opt-outs must be
 * honored within 10 business days: set the row's Status to "Unsubscribed" and stop mailing.
 */

const CONFIG = {
  SHEET_ID: '1nfBx1L0yo4j20qjsfcP4mnaveSe0oQt5uz-78egYqNI',  // Beta Tracker (jameson@foxfinch.co)
  OWNER_EMAIL: 'hello@bidvision.app',  // signup-facing: confirmation-email reply-to (a Google Group; do NOT reuse for self-notifications)
  // Signup-facing FROM address. Verified send-as alias on jameson@foxfinch.co (verification=accepted),
  // so GmailApp.sendEmail({from: SENDER_EMAIL}) sends as hello@bidvision.app (MailApp couldn't do this; it forced From = jameson@foxfinch.co).
  SENDER_EMAIL: 'hello@bidvision.app',
  // Admin signup alerts go HERE, not to OWNER_EMAIL. hello@/support@ are Google Groups
  // jameson@foxfinch.co belongs to, so Gmail self-send dedup suppresses group-addressed
  // mail to Sent only (never an inbox). The primary mailbox + a filterable +tag delivers
  // to the inbox normally (verified 2026-06-24). Email only (SMS declined).
  NOTIFY_EMAIL: 'jameson+bidvision@foxfinch.co',
  // Postal address required in every list email. deploy.sh refuses to deploy while this
  // still contains the placeholder.
  MAILING_ADDRESS: 'FoxFinch Adaptations LLC, 502 W 7th St, Ste 100, Erie, PA 16502',
  DOWNLOAD_URL: 'https://bidvision.app/beta',
  // Anyone can post an address, so this is how many strangers one person could mail in a day.
  // Signups past it are still saved, marked "Welcome email not sent".
  WELCOME_LIMIT: 100,
  BIDSHEET_URL: 'https://jetnet.aa.com/sites/inflight/SitePageModern/335174/current-archive-bid-sheets',
};

function doPost(e) {
  try {
    // Supports both raw body (fetch text/plain) and form parameter
    const raw = e.postData ? e.postData.contents : null;
    const data = JSON.parse(raw || e.parameter.data);

    switch (data.action) {
      case 'register':
        return handleRegistration(data);
      case 'download':
        return handleDownload(data);
      default:
        return respond({ success: false, error: 'Unknown action' });
    }
  } catch (err) {
    console.error(err);
    return respond({ success: false, error: 'failed' });
  }
}

// Anyone can post to this address, so nothing typed is trusted. One plain address only: a list
// ("a@x.com,b@y.com") would mail everyone on it.
function isOneAddress(email) {
  return typeof email === 'string' && email.length <= 254
    && /^[A-Za-z0-9_][A-Za-z0-9!#$%&'*+\/=?^_`{|}~-]*(\.[A-Za-z0-9!#$%&'*+\/=?^_`{|}~-]+)*@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/.test(email);
}

// Typed text on its way into the sheet or an alert: one line, limited length, starting with a
// letter or digit. Google Sheets runs a value that starts with "=" or "+" as a formula.
function cleanText(value, max) {
  if (typeof value !== 'string') return '';
  return value.replace(/[\s\p{C}]+/gu, ' ').replace(/^[^\p{L}\p{N}]+/u, '').slice(0, max).trim();
}

function handleRegistration(data) {
  const email = data.email;
  // The live page can't see a refusal, so an odd name (an emoji, say) is saved without the name.
  const typedName = typeof data.name === 'string' && data.name.trim();
  const name = typedName ? cleanText(data.name, 80) || '(no name)' : '';
  const platform = cleanText(data.platform, 40);
  // Any three capitals, not the page's list, so a base added to the page works here too.
  const base = /^[A-Z]{3}$/.test(data.base) ? data.base : '';
  if (!isOneAddress(email)) return respond({ success: false, error: 'bad_email' });
  if (!name || !base) return respond({ success: false, error: 'missing_fields' });

  const sheet = SpreadsheetApp.openById(CONFIG.SHEET_ID).getSheetByName('Testers');

  // Check for duplicate email
  const emails = sheet.getRange('H2:H').getValues().flat().map(e => String(e).trim().toLowerCase());
  const isDuplicate = emails.includes(email.toLowerCase());

  if (!isDuplicate) {
    let turn;  // this signup's place among today's welcome emails, 0 if it can't be counted
    try {
      turn = withLock(countWelcome);
    } catch (err) {
      console.error(err);
      turn = 0;
    }
    const welcome = turn >= 1 && turn <= CONFIG.WELCOME_LIMIT;

    // Write to sheet: Name | Base | Platform | Status | Registered | BP1 | BP2 | Email | Phone | SMS | Code Used | Notes
    // Platform is detected by the page, not asked. Phone, SMS and Code Used are columns from the
    // original beta sheet; the form no longer fills them. Notes records the consent basis.
    sheet.appendRow([
      name,
      base,
      platform,
      'Subscribed',
      new Date().toISOString(),
      '',  // BP1 Engaged
      '',  // BP2 Engaged
      email,
      '',    // Phone
      'No',  // SMS
      '',  // Code Used
      'Opted in via /beta signup (updates + marketing), ' + new Date().toISOString().slice(0, 10)
        + (welcome ? '' : '; Welcome email not sent'),  // Notes
    ]);

    if (welcome) sendWelcomeEmail(email);
    if (turn <= CONFIG.WELCOME_LIMIT) notifyOwner(name, base, email, platform, welcome);
    else if (turn === CONFIG.WELCOME_LIMIT + 1) notifyOwnerOfLimit();
  }

  return respond({ success: true });
}

// Counts one more new signup today (New York time) and returns which one it is.
function countWelcome() {
  const props = PropertiesService.getScriptProperties();
  const today = Utilities.formatDate(new Date(), 'America/New_York', 'yyyy-MM-dd');
  const [day, count] = (props.getProperty('WELCOMES') || '').split(' ');
  const turn = day === today ? Number(count) + 1 : 1;
  props.setProperty('WELCOMES', `${today} ${turn}`);
  return turn;
}

// One request at a time.
function withLock(work) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) throw new Error('busy');
  try {
    return work();
  } finally {
    lock.releaseLock();
  }
}

// Logs a download-button click: who (email) downloaded what (platform + version) when.
// Deliberately minimal: no IP, no user-agent, no fingerprint. Auto-creates the tab.
function handleDownload(data) {
  const ss = SpreadsheetApp.openById(CONFIG.SHEET_ID);
  let sheet = ss.getSheetByName('Downloads');
  if (!sheet) {
    sheet = ss.insertSheet('Downloads');
    sheet.appendRow(['Timestamp', 'Email', 'Platform', 'Version']);
  }
  sheet.appendRow([
    new Date().toISOString(),
    isOneAddress(data.email) ? data.email : '(unknown)',
    cleanText(data.platform, 40),
    cleanText(data.version, 40),
  ]);
  return respond({ success: true });
}

// The welcome email: the download link, where to get a bid sheet, and the feedback ask. It is
// the first email on the list, so it carries the unsubscribe route and postal address like
// every list email. Replies route to the support group (OWNER_EMAIL), not a personal line.
// Nothing typed goes in it: anyone can post a name with someone else's address.
function sendWelcomeEmail(email) {
  const subject = 'Your BidVision download';
  const htmlBody = `
    <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 520px; margin: 0 auto; color: #2A2A28;">
      <div style="text-align: center; padding: 32px 0 24px;">
        <h1 style="font-size: 24px; margin: 0;">
          <span style="font-weight: 700; color: #8B5E3C;">BID</span><span style="font-weight: 300; color: #8B5E3C; letter-spacing: 0.06em;">VISION</span>
        </h1>
      </div>

      <p>Hey there,</p>

      <p>Thanks for signing up. BidVision is a search tool for your bid sheet: it finds the trips that fit your schedule and preferences.</p>

      <p>The downloads for Mac, Windows, Android, iPhone and iPad are here: <a href="${CONFIG.DOWNLOAD_URL}" style="color: #8B5E3C;">bidvision.app/beta</a>. On another device, sign up again with the same email and the downloads open there too. On Mac, Windows and Android this version works until November 20, 2027; on iPhone and iPad it comes through Apple's TestFlight app.</p>

      <p>To get your bid sheet, open <a href="${CONFIG.BIDSHEET_URL}" style="color: #8B5E3C;">PBS Bid Packets on Jetnet</a> (sign in if asked), open your base's Sequences for the month, then Download original file.</p>

      <p style="line-height: 1.8;">Once you've tried it, a quick reply helps a lot: did it install, did your bid sheet load, did it find trips that fit, was it useful? Even a one-word answer helps.</p>

      <p style="margin-top: 24px; padding-top: 16px; border-top: 1px solid #EDE8DE; font-size: 13px; color: #7A766F;">
        Your bid sheets stay on your device. You're getting this because you signed up at bidvision.app, which means occasional emails about BidVision. To unsubscribe, reply with "unsubscribe" or write to hello@bidvision.app.<br><br>
        ${CONFIG.MAILING_ADDRESS}
      </p>
    </div>
  `;

  const plainBody = [
    `Hey there,`,
    ``,
    `Thanks for signing up. BidVision is a search tool for your bid sheet: it finds the trips that fit your schedule and preferences.`,
    ``,
    `The downloads for Mac, Windows, Android, iPhone and iPad are here: ${CONFIG.DOWNLOAD_URL}`,
    `On another device, sign up again with the same email and the downloads open there too. On Mac, Windows and Android this version works until November 20, 2027; on iPhone and iPad it comes through Apple's TestFlight app.`,
    ``,
    `To get your bid sheet, open PBS Bid Packets on Jetnet (sign in if asked), open your base's Sequences for the month, then Download original file:`,
    CONFIG.BIDSHEET_URL,
    ``,
    `Once you've tried it, a quick reply helps a lot: did it install, did your bid sheet load, did it find trips that fit, was it useful? Even a one-word answer helps.`,
    ``,
    `--`,
    `Your bid sheets stay on your device. You're getting this because you signed up at bidvision.app, which means occasional emails about BidVision. To unsubscribe, reply with "unsubscribe" or write to hello@bidvision.app.`,
    CONFIG.MAILING_ADDRESS,
  ].join('\n');

  // GmailApp (not MailApp) so we can set from: a verified alias and leave an auditable Sent copy.
  GmailApp.sendEmail(email, subject, plainBody, {
    htmlBody: htmlBody,
    from: CONFIG.SENDER_EMAIL,
    replyTo: CONFIG.OWNER_EMAIL,
    name: 'BidVision',
  });
}

// Typed text for the owner's alert: letters and plain punctuation, with a space after every dot
// and slash, because mail apps turn "evil.example/x" into a live link by themselves.
function forAlert(text) {
  return text.replace(/[^\p{L}\p{M} '’.()\/-]+/gu, ' ').replace(/([.\/])(?=\S)/g, '$1 ').replace(/ +/g, ' ').trim();
}

function notifyOwner(name, base, email, platform, welcomed) {
  name = forAlert(name);
  platform = forAlert(platform);
  // An address may hold "/" or "?", enough to look like a link. Those few are left to the tracker.
  if (!/^[\w.+'-]+@/.test(email)) email = '(unusual, see the tracker)';
  MailApp.sendEmail({
    to: CONFIG.NOTIFY_EMAIL,
    subject: `BidVision list: new signup (${name}, ${base})`,
    body: [
      `New signup (opted in to BidVision emails):`,
      `  Name: ${name}`,
      `  Email: ${email}`,
      `  Base: ${base}`,
      `  Platform (detected): ${platform || 'Unknown'}`,
      welcomed
        ? `  Welcome email: sent (download link, bid sheet route, feedback ask)`
        : `  Welcome email: NOT SENT (see the script's executions log)`,
      ``,
      `View tracker: https://docs.google.com/spreadsheets/d/${CONFIG.SHEET_ID}/edit`,
    ].join('\n'),
  });
}

function notifyOwnerOfLimit() {
  MailApp.sendEmail({
    to: CONFIG.NOTIFY_EMAIL,
    subject: `BidVision list: ${CONFIG.WELCOME_LIMIT} welcome emails sent today, no more until tomorrow`,
    body: [
      `Signups are still being saved. Each one from here on has "Welcome email not sent" in its Notes,`,
      `and there are no more alerts today. If the names or addresses look odd, someone may be`,
      `posting other people's addresses.`,
      ``,
      `View tracker: https://docs.google.com/spreadsheets/d/${CONFIG.SHEET_ID}/edit`,
    ].join('\n'),
  });
}

function respond(data) {
  return ContentService
    .createTextOutput(JSON.stringify(data))
    .setMimeType(ContentService.MimeType.JSON);
}

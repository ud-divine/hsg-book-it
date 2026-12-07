import { createHash, randomUUID } from 'node:crypto';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const zurichOffset = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/Zurich',
  timeZoneName: 'longOffset',
});

export function calendarFileName(booking) {
  if (booking.id == null || String(booking.id).trim() === '') {
    throw new Error('The booking reference is required.');
  }
  const hash = createHash('sha256').update(String(booking.id)).digest('hex');
  return `hsg-${hash.slice(0, 32)}.ics`;
}

function utcCalendarStamp(value) {
  return value.toISOString().replace(/[-:]|\.\d{3}/g, '');
}

function fromZurich(date, time) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time)) {
    throw new Error('Invalid booking date or time.');
  }
  const wallTime = new Date(`${date}T${time}:00Z`);
  if (Number.isNaN(wallTime.getTime()) || wallTime.toISOString().slice(0, 10) !== date) {
    throw new Error('Invalid booking date.');
  }
  // Study spaces are available outside the clock-change hours in Zurich.
  const parts = zurichOffset.formatToParts(wallTime);
  const offset = parts.find(({ type }) => type === 'timeZoneName')?.value;
  const match = /^GMT([+-])(\d{2}):(\d{2})$/.exec(offset ?? '');
  if (!match) throw new Error('The Europe/Zurich time zone is unavailable.');
  const minutes = (Number(match[2]) * 60 + Number(match[3])) * (match[1] === '+' ? 1 : -1);
  return new Date(wallTime.getTime() - minutes * 60_000);
}

function escapeText(value) {
  return String(value)
    .replace(/\\/g, '\\\\')
    .replace(/\r\n|[\r\n]/g, '\\n')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/[,;]/g, '\\$&');
}

function foldLine(line) {
  let folded = '';
  let lineBytes = 0;
  for (const character of line) {
    const characterBytes = Buffer.byteLength(character);
    if (lineBytes + characterBytes > 75) {
      folded += '\r\n ';
      lineBytes = 1;
    }
    folded += character;
    lineBytes += characterBytes;
  }
  return folded;
}

function createEvent(booking, fileName) {
  const start = fromZurich(booking.date, booking.start);
  const end = fromZurich(booking.date, booking.end);
  if (end <= start) throw new Error('The booking must end after it starts.');

  const seat = String(booking.seat ?? '').trim();
  const title = seat ? `HSG Library · ${seat}` : 'HSG Library';
  const checkIn = 'Scan the QR code at your seat when you arrive.';
  const description = booking.reference ? `Book it reservation ${booking.reference}. ${checkIn}` : checkIn;
  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Book it Assistant//HSG Library//EN',
    'CALSCALE:GREGORIAN',
    'BEGIN:VEVENT',
    `UID:${fileName.slice(0, -4)}@hsg-book-it.local`,
    `DTSTAMP:${utcCalendarStamp(new Date())}`,
    `DTSTART:${utcCalendarStamp(start)}`,
    `DTEND:${utcCalendarStamp(end)}`,
    `SUMMARY:${escapeText(title)}`,
    'LOCATION:HSG Library\\, St. Gallen',
    `DESCRIPTION:${escapeText(description)}`,
    'STATUS:CONFIRMED',
    'BEGIN:VALARM',
    'TRIGGER:-PT5M',
    'ACTION:DISPLAY',
    'DESCRIPTION:Scan the QR code at your seat when you arrive.',
    'END:VALARM',
    'END:VEVENT',
    'END:VCALENDAR',
    '',
  ].map(foldLine).join('\r\n');
}

async function exportEvent(outputDir, fileName, event) {
  await mkdir(outputDir, { recursive: true });
  const temporary = join(outputDir, `${randomUUID()}.tmp`);
  try {
    await writeFile(temporary, event, { encoding: 'utf8', flag: 'wx' });
    await rename(temporary, join(outputDir, fileName));
  } finally {
    await rm(temporary, { force: true });
  }
}

function appleUrl(value, base) {
  let url;
  try {
    url = new URL(value, base);
  } catch {
    throw new Error('Enter the HTTPS URL of your iCloud calendar.');
  }
  if (url.protocol !== 'https:' || !/^(?:p\d+-)?caldav\.icloud\.com$/.test(url.hostname)
      || url.port || url.username || url.password || url.search || url.hash) {
    throw new Error('iCloud returned an invalid CalDAV URL.');
  }
  return url;
}

function isCalendarCollection(url) {
  return /^\/\d+\/calendars\/[^/]+\/?$/.test(url.pathname);
}

// Extract the named properties from Apple's DAV response, regardless of its namespace prefixes.
function xmlElements(xml, name) {
  const tag = `((?:[\\w.-]+:)?${name})`;
  return [...xml.matchAll(new RegExp(`<${tag}(?:\\s[^>]*?)?(?<!/)>([\\s\\S]*?)<\\/\\1\\s*>`, 'g'))]
    .map((match) => match[2]);
}

function xmlText(value = '') {
  const text = value.trim();
  if (text.startsWith('<![CDATA[') && text.endsWith(']]>')) return text.slice(9, -3);
  const entities = { amp: '&', lt: '<', gt: '>', apos: "'", quot: '"' };
  return text.replace(/&(amp|lt|gt|apos|quot|#\d+|#x[\da-fA-F]+);/g, (match, entity) => {
    if (entity[0] !== '#') return entities[entity];
    const point = entity[1] === 'x' ? Number.parseInt(entity.slice(2), 16) : Number(entity.slice(1));
    return point <= 0x10ffff ? String.fromCodePoint(point) : match;
  });
}

function successfulProps(item) {
  return xmlElements(item, 'propstat').filter((block) => {
    const [status] = xmlElements(block, 'status');
    return /\s2\d\d(?:\s|$)/.test(status ?? '');
  }).join('\n');
}

async function davProperties(startUrl, authorization, depth, properties, signal) {
  let url = appleUrl(startUrl);
  for (let redirect = 0; redirect < 4; redirect += 1) {
    const response = await fetch(url, {
      method: 'PROPFIND',
      redirect: 'manual',
      signal,
      headers: { Authorization: authorization, Depth: depth, 'Content-Type': 'application/xml; charset=utf-8' },
      body: `<d:propfind xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:prop>${properties}</d:prop></d:propfind>`,
    });
    if (response.status === 207) return { xml: await response.text(), url };
    await response.body?.cancel();
    const location = response.headers.get('Location');
    if (!location || ![301, 302, 303, 307, 308].includes(response.status)) {
      throw new Error(`iCloud returned HTTP ${response.status} while looking up the calendar.`);
    }
    url = appleUrl(location, url);
  }
  throw new Error('iCloud returned too many redirects during calendar lookup.');
}

function propertyUrl(response, property) {
  for (const item of xmlElements(response.xml, 'response')) {
    const [value] = xmlElements(successfulProps(item), property);
    const href = xmlText(xmlElements(value ?? '', 'href')[0]);
    if (href) return appleUrl(href, response.url);
  }
  throw new Error('Could not find the iCloud calendar folder.');
}

async function discoverCalendar(name, authorization, signal) {
  const account = await davProperties('https://caldav.icloud.com/', authorization, '0',
    '<d:current-user-principal/>', signal);
  const principal = await davProperties(propertyUrl(account, 'current-user-principal'), authorization, '0',
    '<c:calendar-home-set/>', signal);
  const home = await davProperties(propertyUrl(principal, 'calendar-home-set'), authorization, '1',
    '<d:displayname/><d:resourcetype/><c:supported-calendar-component-set/>', signal);
  const candidates = new Set();
  for (const item of xmlElements(home.xml, 'response')) {
    const properties = successfulProps(item);
    const displayName = xmlText(xmlElements(properties, 'displayname')[0]).trim().normalize();
    const [resourceType] = xmlElements(properties, 'resourcetype');
    const [components] = xmlElements(properties, 'supported-calendar-component-set');
    if (displayName !== name || !/<(?:[\w.-]+:)?calendar(?:\s|\/?>)/.test(resourceType ?? '')
        || (components && !/\bname\s*=\s*['"]VEVENT['"]/.test(components))) continue;
    const href = xmlText(xmlElements(item, 'href')[0]);
    if (!href) continue;
    const url = appleUrl(href, home.url);
    if (isCalendarCollection(url)) candidates.add(url.href.replace(/\/$/, ''));
  }
  if (candidates.size > 1) throw new Error('Several calendars share this name. Use a unique name or the CalDAV URL.');
  if (candidates.size === 0) throw new Error('Calendar not found. Check its exact name in iCloud.');
  return new URL([...candidates][0]);
}

async function syncCalendar(settings, fileName, event) {
  const email = process.env.HSG_ICLOUD_EMAIL?.trim();
  const password = process.env.HSG_ICLOUD_APP_PASSWORD?.trim();
  if (!email || !password) throw new Error('Configure HSG_ICLOUD_EMAIL and HSG_ICLOUD_APP_PASSWORD.');
  const authorization = `Basic ${Buffer.from(`${email}:${password}`, 'utf8').toString('base64')}`;
  const signal = AbortSignal.timeout(18_000);
  const url = settings.icloudCalendarUrl ? appleUrl(settings.icloudCalendarUrl)
    : await discoverCalendar(settings.icloudCalendarName.trim().normalize(), authorization, signal);
  if (!isCalendarCollection(url)) {
    throw new Error('Enter the iCloud CalDAV URL with its calendar collection ID.');
  }
  url.pathname = `${url.pathname.replace(/\/$/, '')}/${fileName}`;

  const response = await fetch(url, {
    method: 'PUT',
    redirect: 'error',
    signal,
    headers: {
      Authorization: authorization,
      'Content-Type': 'text/calendar; charset=utf-8',
      'If-None-Match': '*',
    },
    body: event,
  });
  await response.body?.cancel();
  if (!response.ok && response.status !== 412) {
    throw new Error(`iCloud returned HTTP ${response.status}.`);
  }
}

async function pushToIphone(booking, title = 'HSG library seat booked', instruction = '') {
  const token = process.env.HSG_PUSHOVER_TOKEN?.trim();
  const user = process.env.HSG_PUSHOVER_USER?.trim();
  if (!token || !user) throw new Error('Configure HSG_PUSHOVER_TOKEN and HSG_PUSHOVER_USER.');

  const seat = String(booking.seat ?? '').trim().slice(0, 160);
  const schedule = `${booking.date.split('-').reverse().join('.')} · ${booking.start}–${booking.end}`;
  const message = [schedule, seat, instruction].filter(Boolean).join(' · ');
  const response = await fetch('https://api.pushover.net/1/messages.json', {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(10_000),
    body: new URLSearchParams({ token, user, title, message }),
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`Pushover returned HTTP ${response.status}.`);
  }
  if ((await response.json()).status !== 1) throw new Error('Pushover rejected the notification.');
}

export async function notifyPreparation(booking) {
  await pushToIphone(booking, 'HSG library seat ready to review', 'Open the Book it tab in Chrome.');
}

/**
 * Send one confirmed booking. Booking shape: { id, date: 'YYYY-MM-DD', start: 'HH:MM', end: 'HH:MM', seat, reference? }.
 * Always export an .ics file. Optional settings: { pushover, icloudCalendarName, icloudCalendarUrl }.
 * Pushover reads HSG_PUSHOVER_TOKEN and HSG_PUSHOVER_USER. iCloud reads HSG_ICLOUD_EMAIL
 * and HSG_ICLOUD_APP_PASSWORD, using an Apple app-specific password and a writable collection.
 * Returns messages for unsuccessful destinations. A caller must not rebook to retry delivery.
 */
export async function notify(booking, outputDir, settings = {}) {
  let fileName;
  let event;
  try {
    fileName = calendarFileName(booking);
    event = createEvent(booking, fileName);
  } catch (error) {
    return [`Calendar. ${error.message}`];
  }

  const deliveries = [[
    'Calendar file',
    exportEvent(outputDir, fileName, event).catch(() => {
      throw new Error('Could not write the local file.');
    }),
  ]];
  if (settings.icloudCalendarUrl || settings.icloudCalendarName) {
    deliveries.push(['iCloud Calendar', syncCalendar(settings, fileName, event)]);
  }
  if (settings.pushover) deliveries.push(['iPhone notification', pushToIphone(booking)]);

  const results = await Promise.allSettled(deliveries.map(([, delivery]) => delivery));
  return results.flatMap((result, index) => {
    if (result.status === 'fulfilled') return [];
    const message = result.reason instanceof TypeError || result.reason instanceof SyntaxError
      ? 'The service is unreachable or its response is invalid.'
      : result.reason.message;
    return [`${deliveries[index][0]}. ${message}`];
  });
}

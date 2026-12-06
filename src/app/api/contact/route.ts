import { NextRequest, NextResponse } from 'next/server';
import nodemailer from 'nodemailer';
import {
  buildNotificationEmail,
  buildConfirmationEmail,
  type EmailData,
} from '@/lib/email-templates';
import { verifyTurnstile } from '@/lib/turnstile';
import { rateLimit, clientIp } from '@/lib/rate-limit';
import { checkFormToken } from '@/lib/form-token';
import { parsePhoneNumberFromString } from 'libphonenumber-js/max';

const ALLOWED_SERVICES = [
  'skilled-immigration',
  'study-permits',
  'business-residency',
  'work-permits',
  'permanent-residency',
  'family-sponsorship',
  'travel-visas',
  'general-inquiry',
  '',
];

function sanitize(value: unknown, maxLen = 1000): string {
  if (typeof value !== 'string') return '';
  return value.trim().slice(0, maxLen);
}

export async function POST(req: NextRequest) {
  // ── 1. Parse body ──────────────────────────────────────────────────────────
  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Invalid request body' }, { status: 400 });
  }

  // ── 2. Honeypot check ──────────────────────────────────────────────────────
  // If the hidden _gotcha field is filled, silently succeed without sending
  // any email (bots fill all fields; real users never see this field).
  const gotcha = sanitize(body._gotcha, 200);
  if (gotcha) {
    return NextResponse.json({ success: true });
  }

  // ── 2b. Rate limit per IP: 5 submissions an hour ──────────────────────────
  const ip = clientIp(req.headers);
  const ipLimit = await rateLimit(`contact:ip:${ip ?? 'unknown'}`, 5, 60 * 60);
  if (!ipLimit.allowed) {
    return NextResponse.json(
      { error: 'Too many submissions — please try again later or contact us directly.' },
      { status: 429, headers: { 'Retry-After': String(ipLimit.retryAfterSec) } }
    );
  }

  // ── 3. Extract & sanitise fields ──────────────────────────────────────────
  const fullName = sanitize(body.fullName);
  const email = sanitize(body.email, 320);
  const rawPhone = sanitize(body.phone, 40);
  const service = sanitize(body.service);
  const destination = sanitize(body.destination);
  const message = sanitize(body.message, 4000);
  const rawLocale = sanitize(body.locale, 5);
  const locale: 'en' | 'ar' = rawLocale === 'ar' ? 'ar' : 'en';

  // ── 4. Validation ─────────────────────────────────────────────────────────
  if (!fullName || fullName.length < 2) {
    return NextResponse.json(
      { error: 'Full name is required (minimum 2 characters)' },
      { status: 400 }
    );
  }
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return NextResponse.json(
      { error: 'A valid email address is required' },
      { status: 400 }
    );
  }
  // Phone is required and must be a real number. Without a country code it
  // is read as a Qatar number.
  const parsedPhone = rawPhone ? parsePhoneNumberFromString(rawPhone, 'QA') : undefined;
  if (!parsedPhone || !parsedPhone.isValid()) {
    return NextResponse.json(
      {
        error: rawPhone
          ? 'Please enter a valid phone number, including the country code (e.g. +974 5500 0000).'
          : 'A phone number is required.',
      },
      { status: 400 }
    );
  }
  const phone = parsedPhone.formatInternational();
  if (service && !ALLOWED_SERVICES.includes(service)) {
    return NextResponse.json(
      { error: 'Invalid service selection' },
      { status: 400 }
    );
  }

  // ── 4a. Timing check: the form must have been loaded, at least a few ──────
  // seconds before it was sent (see lib/form-token.ts).
  const formCheck = checkFormToken(sanitize(body.formToken, 200));
  if (formCheck !== 'ok') {
    console.warn('[contact/route] form token rejected:', formCheck, ip);
    return NextResponse.json(
      {
        error:
          formCheck === 'expired'
            ? 'This page has been open for a long time — please refresh it and try again.'
            : 'Security check failed — please refresh the page and try again.',
      },
      { status: 403 }
    );
  }

  // ── 4b. Bot check (Cloudflare Turnstile) ──────────────────────────────────
  const turnstileToken = sanitize(body.turnstileToken, 4096);
  if (!(await verifyTurnstile(turnstileToken, ip))) {
    return NextResponse.json(
      { error: 'Security check failed — please refresh the page and try again.' },
      { status: 403 }
    );
  }

  // ── 4c. Rate limit per email: 3 a day ─────────────────────────────────────
  // Stops the form being used to flood one person's inbox with confirmations.
  const emailLimit = await rateLimit(
    `contact:email:${email.toLowerCase()}`,
    3,
    24 * 60 * 60
  );
  if (!emailLimit.allowed) {
    return NextResponse.json(
      { error: 'We have already received your inquiry — our team will be in touch shortly.' },
      { status: 429, headers: { 'Retry-After': String(emailLimit.retryAfterSec) } }
    );
  }

  // ── 5. SMTP configuration ─────────────────────────────────────────────────
  const smtpHost = process.env.SMTP_HOST;
  const smtpPort = parseInt(process.env.SMTP_PORT ?? '465', 10);
  const smtpUser = process.env.SMTP_USER;
  const smtpPass = process.env.SMTP_PASS;
  const recipientEmail =
    process.env.CONTACT_EMAIL ?? 'info@kms-consultants.com';

  if (!smtpHost || !smtpUser || !smtpPass) {
    console.error('[contact/route] SMTP environment variables not configured');
    return NextResponse.json(
      { error: 'Email service not configured' },
      { status: 503 }
    );
  }

  const transporter = nodemailer.createTransport({
    host: smtpHost,
    port: smtpPort,
    secure: smtpPort === 465,
    auth: { user: smtpUser, pass: smtpPass },
  });

  // ── 6. Build email data ──────────────────────────────────────────────────
  const emailData: EmailData = {
    fullName,
    email,
    phone: phone || undefined,
    service: service || undefined,
    destination: destination || undefined,
    message: message || undefined,
    locale,
  };

  // ── 7. Send both emails ──────────────────────────────────────────────────
  try {
    // (a) Internal notification to KMS team
    await transporter.sendMail({
      from: `"KMS Website" <${smtpUser}>`,
      to: recipientEmail,
      replyTo: email,
      subject: `New Inquiry from ${fullName}${service ? ` — ${service}` : ''}`,
      html: buildNotificationEmail(emailData),
    });

    // (b) Confirmation / thank-you to the submitter
    const confirmationSubject =
      locale === 'ar'
        ? 'KMS Consultants — تم استلام استفسارك'
        : 'KMS Consultants — We Have Received Your Inquiry';

    await transporter.sendMail({
      from: `"KMS Consultants" <${smtpUser}>`,
      to: email,
      subject: confirmationSubject,
      html: buildConfirmationEmail(emailData),
    });

    return NextResponse.json({ success: true });
  } catch (err) {
    console.error('[contact/route] Email send error:', err);
    return NextResponse.json(
      { success: false, error: 'Failed to send email — please try again or contact us directly.' },
      { status: 500 }
    );
  }
}

import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Signed "form shown at" timestamp.
 *
 * The form fetches one when it loads and sends it back with the enquiry.
 * The server rejects a submission with no token, a forged token, one sent
 * less than MIN_SECONDS after the form loaded (faster than a person can
 * type), or one older than MAX_SECONDS.
 *
 * Signed with FORM_SIGNING_SECRET, or TURNSTILE_SECRET_KEY if that isn't set.
 */

const MIN_SECONDS = 3;
const MAX_SECONDS = 7 * 24 * 60 * 60;

function secret(): string | undefined {
  return process.env.FORM_SIGNING_SECRET || process.env.TURNSTILE_SECRET_KEY;
}

function sign(payload: string, key: string): string {
  return createHmac('sha256', key).update(`kms-form:${payload}`).digest('base64url');
}

export function issueFormToken(): string | null {
  const key = secret();
  if (!key) return null;
  const ts = String(Date.now());
  return `${ts}.${sign(ts, key)}`;
}

export type FormTokenCheck = 'ok' | 'missing' | 'invalid' | 'too-fast' | 'expired';

export function checkFormToken(token: string): FormTokenCheck {
  const key = secret();
  if (!key) {
    // Same rule as Turnstile: never skip the check on the live site.
    return process.env.VERCEL_ENV === 'production' ? 'invalid' : 'ok';
  }
  if (!token) return 'missing';

  const [ts, sig] = token.split('.');
  if (!ts || !sig || !/^\d{13}$/.test(ts)) return 'invalid';

  const expected = Buffer.from(sign(ts, key));
  const given = Buffer.from(sig);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) {
    return 'invalid';
  }

  const ageSec = (Date.now() - Number(ts)) / 1000;
  if (ageSec < MIN_SECONDS) return 'too-fast';
  if (ageSec > MAX_SECONDS) return 'expired';
  return 'ok';
}

/**
 * Cloudflare Turnstile server-side check.
 *
 * Needs TURNSTILE_SECRET_KEY. On the live site (VERCEL_ENV=production) a
 * missing key rejects every submission, so a lost key can't silently switch
 * the protection off. Locally and on preview deploys the check is skipped
 * when no key is set.
 *
 * On the live site the token must also have been earned on our own domain
 * and by our contact form widget (action "contact").
 */
const VERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';

export const TURNSTILE_ACTION = 'contact';

const ALLOWED_HOSTNAMES = (
  process.env.TURNSTILE_ALLOWED_HOSTNAMES ??
  'kms-consultants.com,www.kms-consultants.com'
)
  .split(',')
  .map((h) => h.trim().toLowerCase())
  .filter(Boolean);

const isLive = () => process.env.VERCEL_ENV === 'production';

export async function verifyTurnstile(
  token: string,
  ip: string | null
): Promise<boolean> {
  const secret = process.env.TURNSTILE_SECRET_KEY;
  if (!secret) {
    if (isLive()) {
      console.error('[turnstile] TURNSTILE_SECRET_KEY missing on production — rejecting submission');
      return false;
    }
    console.warn('[turnstile] TURNSTILE_SECRET_KEY not set — skipping bot check (not production)');
    return true;
  }
  if (!token) return false;

  const form = new URLSearchParams();
  form.set('secret', secret);
  form.set('response', token);
  if (ip) form.set('remoteip', ip);

  try {
    const res = await fetch(VERIFY_URL, {
      method: 'POST',
      body: form,
      signal: AbortSignal.timeout(8000),
    });
    const data = (await res.json()) as {
      success?: boolean;
      hostname?: string;
      action?: string;
      'error-codes'?: string[];
    };
    if (!data.success) {
      console.warn('[turnstile] rejected:', data['error-codes']);
      return false;
    }
    if (isLive()) {
      const host = (data.hostname ?? '').toLowerCase();
      if (!ALLOWED_HOSTNAMES.includes(host)) {
        console.warn('[turnstile] token from unexpected hostname:', data.hostname);
        return false;
      }
      // Only reject a token that names a different action, so a token that
      // carries no action can't block real enquiries.
      if (data.action && data.action !== TURNSTILE_ACTION) {
        console.warn('[turnstile] token for unexpected action:', data.action);
        return false;
      }
    }
    return true;
  } catch (err) {
    console.error('[turnstile] verify request failed:', err);
    return false;
  }
}

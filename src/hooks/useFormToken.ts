import { useEffect, useState } from 'react';

/** Fetches the signed "form shown at" timestamp once, when the form loads. */
export function useFormToken(): string {
  const [token, setToken] = useState('');

  useEffect(() => {
    let cancelled = false;
    fetch('/api/contact/token', { cache: 'no-store' })
      .then((r) => r.json())
      .then((d: { token?: string }) => {
        if (!cancelled) setToken(d.token ?? '');
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  return token;
}

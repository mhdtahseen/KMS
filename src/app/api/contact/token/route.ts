import { NextResponse } from 'next/server';
import { issueFormToken } from '@/lib/form-token';

// Hands the contact forms a signed "form shown at" timestamp. Never cached:
// every page load needs its own time.
export async function GET() {
  return NextResponse.json(
    { token: issueFormToken() ?? '' },
    { headers: { 'Cache-Control': 'no-store, max-age=0' } }
  );
}

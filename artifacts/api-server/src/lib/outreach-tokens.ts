import { createHmac, timingSafeEqual } from "node:crypto";

function getSigningSecret(): string {
  const secret = process.env.OUTREACH_UNSUBSCRIBE_SECRET || process.env.SESSION_SECRET;
  if (!secret) throw new Error("Outreach unsubscribe signing secret is not configured");
  return secret;
}

export function createUnsubscribeToken(customerId: number): string {
  if (!Number.isInteger(customerId) || customerId <= 0) throw new Error("Invalid customer id");
  const payload = `v1.${customerId}`;
  const signature = createHmac("sha256", getSigningSecret()).update(payload).digest("base64url");
  return `${payload}.${signature}`;
}

export function verifyUnsubscribeToken(token: string): number | null {
  const match = /^v1\.([1-9]\d*)\.([A-Za-z0-9_-]{43})$/.exec(token);
  if (!match) return null;
  const customerId = Number(match[1]);
  if (!Number.isSafeInteger(customerId)) return null;
  try {
    const payload = `v1.${customerId}`;
    const expected = createHmac("sha256", getSigningSecret()).update(payload).digest();
    const supplied = Buffer.from(match[2], "base64url");
    return supplied.length === expected.length && timingSafeEqual(expected, supplied) ? customerId : null;
  } catch {
    return null;
  }
}

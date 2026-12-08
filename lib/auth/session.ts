// Signed, expiring admin session tokens.
//
// Before: the session cookie's value WAS the server secret. Every logged-in
// device held the same never-expiring master value, and changing the shared
// password didn't log anyone out.
//
// Now: the cookie holds a small payload (issued/expires timestamps) plus an
// HMAC signature. Only the server can produce a valid signature, the token
// expires on its own, and the signing key includes the shared password, so
// changing the password invalidates every existing session.
//
// This uses the Web Crypto API (crypto.subtle) rather than node:crypto so it
// works anywhere Next.js runs code, including proxy.ts.

export const SESSION_COOKIE_NAME = "speakstock_session";
export const SESSION_MAX_AGE_SECONDS = 60 * 60 * 24 * 14; // 14 days

const TOKEN_VERSION = 1;

type SessionPayload = {
  v: number;
  iat: number; // issued at (unix seconds)
  exp: number; // expires at (unix seconds)
};

const encoder = new TextEncoder();

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(value: string): Uint8Array<ArrayBuffer> {
  const base64 = value.replace(/-/g, "+").replace(/_/g, "/");
  const padded = base64 + "=".repeat((4 - (base64.length % 4)) % 4);
  return Uint8Array.from(atob(padded), (char) => char.charCodeAt(0));
}

async function getSigningKey(): Promise<CryptoKey | null> {
  const sessionSecret = process.env.SPEAKSTOCK_SESSION_SECRET;
  const sharedPassword = process.env.SPEAKSTOCK_SHARED_PASSWORD;

  if (!sessionSecret || !sharedPassword) {
    return null;
  }

  // Mixing the password into the key is what makes a password change
  // log everyone out: old signatures no longer verify.
  return crypto.subtle.importKey(
    "raw",
    encoder.encode(`${sessionSecret}\u0000${sharedPassword}`),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
}

export async function createSessionToken(): Promise<string> {
  const key = await getSigningKey();

  if (!key) {
    throw new Error(
      "SPEAKSTOCK_SESSION_SECRET and SPEAKSTOCK_SHARED_PASSWORD must be set.",
    );
  }

  const issuedAt = Math.floor(Date.now() / 1000);
  const payload: SessionPayload = {
    v: TOKEN_VERSION,
    iat: issuedAt,
    exp: issuedAt + SESSION_MAX_AGE_SECONDS,
  };

  const encodedPayload = toBase64Url(encoder.encode(JSON.stringify(payload)));
  const signature = await crypto.subtle.sign(
    "HMAC",
    key,
    encoder.encode(encodedPayload),
  );

  return `${encodedPayload}.${toBase64Url(new Uint8Array(signature))}`;
}

export async function verifySessionToken(
  token: string | undefined,
): Promise<boolean> {
  if (!token) {
    return false;
  }

  try {
    const parts = token.split(".");

    if (parts.length !== 2 || !parts[0] || !parts[1]) {
      return false;
    }

    const [encodedPayload, encodedSignature] = parts;
    const key = await getSigningKey();

    if (!key) {
      return false;
    }

    // subtle.verify compares signatures in constant time.
    const isValidSignature = await crypto.subtle.verify(
      "HMAC",
      key,
      fromBase64Url(encodedSignature),
      encoder.encode(encodedPayload),
    );

    if (!isValidSignature) {
      return false;
    }

    const payload = JSON.parse(
      new TextDecoder().decode(fromBase64Url(encodedPayload)),
    ) as SessionPayload;
    const now = Math.floor(Date.now() / 1000);

    return (
      payload.v === TOKEN_VERSION &&
      Number.isInteger(payload.iat) &&
      Number.isInteger(payload.exp) &&
      payload.iat <= now &&
      payload.exp > now
    );
  } catch {
    // Malformed base64 or JSON: treat as not logged in.
    return false;
  }
}

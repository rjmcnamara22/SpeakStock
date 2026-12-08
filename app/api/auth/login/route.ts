import { createHash, timingSafeEqual } from "node:crypto";
import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import {
  createSessionToken,
  SESSION_COOKIE_NAME,
  SESSION_MAX_AGE_SECONDS,
} from "@/lib/auth/session";
import {
  clearFailedLogins,
  getClientIp,
  isLoginRateLimited,
  LOCKOUT_WINDOW_MINUTES,
  recordFailedLogin,
} from "@/lib/auth/loginRateLimit";

type LoginRequestBody = {
  password?: string;
};

// Compare in constant time. A plain `!==` stops at the first differing
// character, so in theory response timing could leak how much of a guess was
// right. Hashing both sides first gives equal-length buffers, which
// timingSafeEqual requires, without revealing the real password's length.
function passwordsMatch(submitted: string, expected: string): boolean {
  const submittedHash = createHash("sha256").update(submitted).digest();
  const expectedHash = createHash("sha256").update(expected).digest();

  return timingSafeEqual(submittedHash, expectedHash);
}

export async function POST(request: Request) {
  try {
    const expectedPassword = process.env.SPEAKSTOCK_SHARED_PASSWORD;

    if (!expectedPassword) {
      throw new Error("Missing SPEAKSTOCK_SHARED_PASSWORD environment variable.");
    }

    const ip = getClientIp(request);

    // Checked before the password, so a locked-out client can't keep guessing
    // even if a later guess would be right.
    if (await isLoginRateLimited(ip)) {
      return NextResponse.json(
        {
          success: false,
          error: `Too many failed attempts. Try again in ${LOCKOUT_WINDOW_MINUTES} minutes.`,
        },
        { status: 429 },
      );
    }

    const body = (await request.json()) as LoginRequestBody;

    if (
      typeof body.password !== "string" ||
      !passwordsMatch(body.password, expectedPassword)
    ) {
      await recordFailedLogin(ip);

      return NextResponse.json(
        { success: false, error: "Incorrect password." },
        { status: 401 },
      );
    }

    await clearFailedLogins(ip);

    const cookieStore = await cookies();

    cookieStore.set(SESSION_COOKIE_NAME, await createSessionToken(), {
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
      path: "/",
      // Without maxAge the browser decides when the cookie goes away, and
      // phones often keep "session" cookies indefinitely.
      maxAge: SESSION_MAX_AGE_SECONDS,
    });

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error("Login error:", error);

    return NextResponse.json(
      { success: false, error: "Login failed." },
      { status: 500 },
    );
  }
}

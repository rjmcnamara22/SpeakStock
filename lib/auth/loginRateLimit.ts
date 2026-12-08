import { sql } from "@/lib/db/client";

// Failed login attempts are stored in Postgres rather than in memory because
// on Vercel each request can land on a different serverless instance; an
// in-memory counter would reset constantly and be easy to get around.
export const MAX_FAILED_ATTEMPTS = 5;
export const LOCKOUT_WINDOW_MINUTES = 15;

export function getClientIp(request: Request): string {
  // Vercel puts the real client IP first in x-forwarded-for.
  const forwardedFor = request.headers.get("x-forwarded-for");
  const firstIp = forwardedFor?.split(",")[0]?.trim();

  return firstIp || request.headers.get("x-real-ip") || "unknown";
}

/**
 * Returns true if this IP has too many recent failed attempts.
 *
 * Fails open: if the database check errors (for example, the table hasn't
 * been created yet), login still works and the error is logged. Locking
 * everyone out because of a missing table would be worse.
 */
export async function isLoginRateLimited(ip: string): Promise<boolean> {
  try {
    const rows = (await sql`
      SELECT COUNT(*)::int AS count
      FROM login_attempts
      WHERE ip = ${ip}
        AND attempted_at > NOW() - make_interval(mins => ${LOCKOUT_WINDOW_MINUTES});
    `) as { count: number }[];

    return (rows[0]?.count ?? 0) >= MAX_FAILED_ATTEMPTS;
  } catch (error) {
    console.error("Login rate limit check failed:", error);
    return false;
  }
}

export async function recordFailedLogin(ip: string): Promise<void> {
  try {
    await sql.transaction((txn) => [
      txn`INSERT INTO login_attempts (ip, attempted_at) VALUES (${ip}, NOW());`,
      // Housekeeping so the table never grows without bound.
      txn`DELETE FROM login_attempts WHERE attempted_at < NOW() - INTERVAL '1 day';`,
    ]);
  } catch (error) {
    console.error("Failed to record login attempt:", error);
  }
}

export async function clearFailedLogins(ip: string): Promise<void> {
  try {
    await sql`DELETE FROM login_attempts WHERE ip = ${ip};`;
  } catch (error) {
    console.error("Failed to clear login attempts:", error);
  }
}

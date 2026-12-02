// Authentication helpers: signed, expiring session cookies.


declare global {
  interface Env {
    SESSION_SECRET: string;
    R2_ACCOUNT_ID: string;
    R2_ACCESS_KEY_ID: string;
    R2_SECRET_ACCESS_KEY: string;
    R2_BUCKET_NAME: string;
    noteshare_files: R2Bucket;
  }
}

export interface Student {
  id: number;
  name: string;
  phone: string;
}

const COOKIE_NAME = "session";
const COOKIE_MAX_AGE = 60 * 60 * 24 * 7; // 7 days

// Normalize phone: strip spaces/dashes/parens, keep a leading +.
export function normalizePhone(raw: string): string {
  const trimmed = (raw || "").trim();
  const hasPlus = trimmed.startsWith("+");
  const digits = trimmed.replace(/[^\d]/g, "");
  return hasPlus ? `+${digits}` : digits;
}

// HMAC key from SESSION_SECRET.
async function hmacKey(secret: string): Promise<CryptoKey> {
  const enc = new TextEncoder();
  return crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"]
  );
}

async function signSession(studentId: number, expiresAt: number, secret: string): Promise<string> {
  const key = await hmacKey(secret);
  const data = new TextEncoder().encode(`${studentId}.${expiresAt}`);
  const sig = await crypto.subtle.sign("HMAC", key, data);
  return Array.from(new Uint8Array(sig))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function safeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

// Build the Set-Cookie header value.
export async function buildSessionCookie(
  studentId: number,
  secret: string
): Promise<string> {
  const expiresAt = Math.floor(Date.now() / 1000) + COOKIE_MAX_AGE;
  const sig = await signSession(studentId, expiresAt, secret);
  const value = `${studentId}.${expiresAt}.${sig}`;
  return `${COOKIE_NAME}=${value}; HttpOnly; Secure; SameSite=Lax; Max-Age=${COOKIE_MAX_AGE}; Path=/`;
}

export function clearSessionCookie(): string {
  return `${COOKIE_NAME}=; HttpOnly; Secure; SameSite=Lax; Max-Age=0; Path=/`;
}

function parseCookies(header: string | null): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) out[k] = v;
  }
  return out;
}

// Verify the cookie and return the student, or null.
export async function getSessionStudent(
  request: Request,
  env: Env
): Promise<Student | null> {
  const cookies = parseCookies(request.headers.get("Cookie"));
  const raw = cookies[COOKIE_NAME];
  if (!raw) return null;
  const parts = raw.split(".");
  if (parts.length !== 3) return null;
  const studentId = Number(parts[0]);
  const expiresAt = Number(parts[1]);
  const sig = parts[2];
  const now = Math.floor(Date.now() / 1000);
  if (!Number.isInteger(studentId) || studentId <= 0) return null;
  if (!Number.isInteger(expiresAt) || expiresAt <= now || expiresAt > now + COOKIE_MAX_AGE) return null;
  if (!env.SESSION_SECRET || env.SESSION_SECRET.length < 32) return null;
  const expected = await signSession(studentId, expiresAt, env.SESSION_SECRET);
  if (!safeEqualHex(sig, expected)) return null;

  const row = await env.noteshare_db
    .prepare("SELECT id, name, phone, banned FROM student WHERE id = ?")
    .bind(studentId)
    .first<{ id: number; name: string; phone: string; banned: number }>();
  if (!row) return null;
  if (row.banned) return null;
  return { id: row.id, name: row.name, phone: row.phone };
}

// Require a session; returns either { student } or { response } for 401.
export async function requireStudent(
  request: Request,
  env: Env
): Promise<{ student: Student } | { response: Response }> {
  const student = await getSessionStudent(request, env);
  if (!student) {
    return {
      response: Response.json({ error: "Not authenticated" }, { status: 401 }),
    };
  }
  return { student };
}

import type { Student } from "./auth";
import { requireStudent } from "./auth";
import { checkUploadLimits, logUpload, LIMITS } from "./limits";
import { AwsClient } from "aws4fetch";

interface NoteRow {
  id: number;
  course_id: number;
  student_id: number;
  uploader_name: string;
  week: number | null;
  title: string;
  r2_key: string;
  file_type: string;
  original_size_bytes: number;
  compressed_size_bytes: number;
  extracted_text: string | null;
  ocr_confidence: number | null;
  created_at: string;
}

function r2Client(env: Env): AwsClient {
  return new AwsClient({
    accessKeyId: env.R2_ACCESS_KEY_ID,
    secretAccessKey: env.R2_SECRET_ACCESS_KEY,
    service: "s3",
    region: "auto",
  });
}

function r2Endpoint(env: Env, key: string): string {
  return `https://${env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com/${env.R2_BUCKET_NAME}/${key}`;
}

interface UploadClaims {
  student_id: number;
  course_id: number;
  key: string;
  content_type: string;
  expires_at: number;
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function fromBase64Url(value: string): Uint8Array {
  const base64 = value.replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(base64 + "=".repeat((4 - (base64.length % 4)) % 4));
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

async function signUploadPayload(payload: string, secret: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(payload));
  return Array.from(new Uint8Array(signature))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

async function createUploadToken(claims: UploadClaims, secret: string): Promise<string> {
  const payload = toBase64Url(new TextEncoder().encode(JSON.stringify(claims)));
  return `${payload}.${await signUploadPayload(payload, secret)}`;
}

async function verifyUploadToken(token: string, secret: string): Promise<UploadClaims | null> {
  const [payload, signature, extra] = token.split(".");
  if (!payload || !signature || extra !== undefined) return null;
  const expected = await signUploadPayload(payload, secret);
  if (signature.length !== expected.length) return null;
  let difference = 0;
  for (let i = 0; i < signature.length; i++) {
    difference |= signature.charCodeAt(i) ^ expected.charCodeAt(i);
  }
  if (difference !== 0) return null;

  try {
    const claims = JSON.parse(new TextDecoder().decode(fromBase64Url(payload))) as UploadClaims;
    if (
      !Number.isInteger(claims.student_id) ||
      !Number.isInteger(claims.course_id) ||
      typeof claims.key !== "string" ||
      typeof claims.content_type !== "string" ||
      !Number.isInteger(claims.expires_at) ||
      claims.expires_at <= Math.floor(Date.now() / 1000)
    ) return null;
    return claims;
  } catch {
    return null;
  }
}

// PUT /api/notes/upload/:token — stream through the Worker so the byte limit
// is enforced before an object reaches R2.
export async function uploadFile(
  request: Request,
  env: Env,
  token: string
): Promise<Response> {
  const auth = await requireStudent(request, env);
  if ("response" in auth) return auth.response;
  if (!env.SESSION_SECRET || env.SESSION_SECRET.length < 32) {
    return Response.json({ error: "Upload signing is not configured" }, { status: 503 });
  }

  const claims = await verifyUploadToken(token, env.SESSION_SECRET);
  if (!claims || claims.student_id !== auth.student.id) {
    return Response.json({ error: "Invalid or expired upload token" }, { status: 403 });
  }

  const contentType = (request.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
  if (contentType !== claims.content_type) {
    return Response.json({ error: "Content-Type does not match the upload request" }, { status: 415 });
  }

  const declaredLength = Number(request.headers.get("content-length"));
  if (Number.isFinite(declaredLength) && declaredLength > LIMITS.MAX_NOTE_BYTES) {
    return Response.json({ error: "File exceeds the 20 MB limit" }, { status: 413 });
  }
  if (!request.body) return Response.json({ error: "Missing file body" }, { status: 400 });

  const existing = await env.noteshare_files.head(claims.key);
  if (existing) return Response.json({ error: "This upload URL has already been used" }, { status: 409 });

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > LIMITS.MAX_NOTE_BYTES) {
        await reader.cancel();
        return Response.json({ error: "File exceeds the 20 MB limit" }, { status: 413 });
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  if (total === 0) return Response.json({ error: "Empty files are not allowed" }, { status: 400 });

  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }

  const startsWith = (signature: number[]) =>
    signature.every((value, index) => bytes[index] === value);
  let contentMatches = false;

  switch (claims.content_type) {
    case "application/pdf":
      contentMatches = startsWith([0x25, 0x50, 0x44, 0x46, 0x2d]); // %PDF-
      break;
    case "image/jpeg":
      contentMatches = startsWith([0xff, 0xd8, 0xff]);
      break;
    case "image/png":
      contentMatches = startsWith([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
      break;
    case "image/webp":
      contentMatches =
        startsWith([0x52, 0x49, 0x46, 0x46]) &&
        bytes[8] === 0x57 && bytes[9] === 0x45 &&
        bytes[10] === 0x42 && bytes[11] === 0x50;
      break;
    case "text/plain":
      try {
        const decoded = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
        contentMatches = !decoded.includes(String.fromCharCode(0));
      } catch {
        contentMatches = false;
      }
      break;
  }

  if (!contentMatches) {
    return Response.json(
      { error: "File contents do not match the selected file type" },
      { status: 415 }
    );
  }

  await env.noteshare_files.put(claims.key, bytes, {
    httpMetadata: {
      contentType: claims.content_type,
      contentDisposition: "attachment",
    },
  });
  return Response.json({ ok: true, size: total }, { status: 201 });
}

// POST /api/notes/upload-url
export async function createUploadUrl(
  request: Request,
  env: Env
): Promise<Response> {
  const auth = await requireStudent(request, env);
  if ("response" in auth) return auth.response;
  const student: Student = auth.student;

  const body = (await request.json().catch(() => null)) as
    | { filename?: unknown; content_type?: unknown; course_id?: unknown; estimated_bytes?: unknown }
    | null;
  if (!body) return Response.json({ error: "Invalid JSON" }, { status: 400 });

  const filename = typeof body.filename === "string" ? body.filename : "";
  const contentType = typeof body.content_type === "string" ? body.content_type : "";
  const courseId = Number(body.course_id);
  const estimatedBytes = Number(body.estimated_bytes ?? 500 * 1024);
  const allowedContentTypes = new Set(["application/pdf", "image/jpeg", "image/png", "image/webp", "text/plain"]);

  if (!filename || filename.length > 200) {
    return Response.json({ error: "Filename required" }, { status: 400 });
  }
  if (!allowedContentTypes.has(contentType)) {
    return Response.json({ error: "Unsupported content_type" }, { status: 400 });
  }
  if (!Number.isSafeInteger(estimatedBytes) || estimatedBytes <= 0 || estimatedBytes > LIMITS.MAX_NOTE_BYTES) {
    return Response.json({ error: "File must be between 1 byte and 20 MB" }, { status: 400 });
  }
  if (!Number.isInteger(courseId) || courseId <= 0) {
    return Response.json({ error: "course_id required" }, { status: 400 });
  }

  const course = await env.noteshare_db
    .prepare("SELECT id FROM course WHERE id = ?")
    .bind(courseId)
    .first<{ id: number }>();
  if (!course) {
    return Response.json({ error: "Course not found" }, { status: 404 });
  }

  // Self-imposed caps — the real guarantee against R2 charges.
  const limit = await checkUploadLimits(env, student.id, courseId, estimatedBytes);
  if (!limit.allowed) {
    return Response.json({ error: limit.reason }, { status: 429 });
  }

  const safeName = filename.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 100);
  const r2Key = `${student.id}/${courseId}/${Date.now()}-${crypto.randomUUID()}-${safeName}`;

  if (!env.SESSION_SECRET || env.SESSION_SECRET.length < 32) {
    return Response.json({ error: "Upload signing is not configured" }, { status: 503 });
  }
  const claims: UploadClaims = {
    student_id: student.id,
    course_id: courseId,
    key: r2Key,
    content_type: contentType,
    expires_at: Math.floor(Date.now() / 1000) + 300,
  };
  const token = await createUploadToken(claims, env.SESSION_SECRET);
  await logUpload(env, student.id, courseId, estimatedBytes);
  const uploadUrl = new URL(`/api/notes/upload/${token}`, request.url).toString();
  return Response.json({ upload_url: uploadUrl, r2_key: r2Key });
}

// POST /api/notes
export async function createNote(
  request: Request,
  env: Env
): Promise<Response> {
  const auth = await requireStudent(request, env);
  if ("response" in auth) return auth.response;
  const student: Student = auth.student;

  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) return Response.json({ error: "Invalid JSON" }, { status: 400 });

  const courseId = Number(body.course_id);
  const r2Key = typeof body.r2_key === "string" ? body.r2_key : "";
  const title = typeof body.title === "string" ? body.title.trim() : "";
  const fileType = typeof body.file_type === "string" ? body.file_type : "";
  const originalSize = Number(body.original_size_bytes);
  const compressedSize = Number(body.compressed_size_bytes);
  const extractedText = typeof body.extracted_text === "string" ? body.extracted_text : "";
  const week =
    body.week === null || body.week === undefined || body.week === ""
      ? null
      : Number(body.week);
  const ocrConfidence =
    body.ocr_confidence === null || body.ocr_confidence === undefined
      ? null
      : Number(body.ocr_confidence);

  if (!Number.isInteger(courseId) || courseId <= 0) {
    return Response.json({ error: "course_id required" }, { status: 400 });
  }
  if (!r2Key) return Response.json({ error: "r2_key required" }, { status: 400 });
  if (!r2Key.startsWith(`${student.id}/${courseId}/`) || r2Key.includes("..") || r2Key.includes(String.fromCharCode(92))) {
    return Response.json({ error: "Upload does not belong to this account and course" }, { status: 403 });
  }
  if (!title || title.length > 200) {
    return Response.json({ error: "Title required (max 200)" }, { status: 400 });
  }
  if (!["pdf", "image", "text"].includes(fileType)) {
    return Response.json({ error: "file_type must be pdf|image|text" }, { status: 400 });
  }
  if (!Number.isSafeInteger(originalSize) || originalSize < 0) {
    return Response.json({ error: "original_size_bytes required" }, { status: 400 });
  }
  if (!Number.isSafeInteger(compressedSize) || compressedSize < 0 || compressedSize > LIMITS.MAX_NOTE_BYTES) {
    return Response.json({ error: "compressed_size_bytes required" }, { status: 400 });
  }
  if (week !== null && (!Number.isInteger(week) || week < 0 || week > 99)) {
    return Response.json({ error: "Invalid week" }, { status: 400 });
  }
  if (ocrConfidence !== null && !Number.isFinite(ocrConfidence)) {
    return Response.json({ error: "Invalid ocr_confidence" }, { status: 400 });
  }

  const course = await env.noteshare_db
    .prepare("SELECT id FROM course WHERE id = ?")
    .bind(courseId)
    .first<{ id: number }>();
  if (!course) {
    return Response.json({ error: "Course not found" }, { status: 404 });
  }

  const expectedTypes: Record<string, string[]> = {
    pdf: ["application/pdf"],
    image: ["image/jpeg", "image/png", "image/webp"],
    text: ["text/plain"],
  };
  const storedObject = await env.noteshare_files.head(r2Key);
  if (!storedObject) {
    return Response.json({ error: "Uploaded object was not found" }, { status: 400 });
  }

  const actualSize = storedObject.size;
  const actualType = (storedObject.httpMetadata?.contentType || "").split(";")[0].trim().toLowerCase();
  if (!Number.isSafeInteger(actualSize) || actualSize <= 0 || actualSize > LIMITS.MAX_NOTE_BYTES) {
    await env.noteshare_files.delete(r2Key);
    return Response.json({ error: "Uploaded file exceeds the 20 MB limit" }, { status: 400 });
  }
  if (!expectedTypes[fileType].includes(actualType)) {
    await env.noteshare_files.delete(r2Key);
    return Response.json({ error: "Uploaded file content type does not match file_type" }, { status: 400 });
  }

  const alreadyUsed = await env.noteshare_db
    .prepare("SELECT id FROM note WHERE r2_key = ?")
    .bind(r2Key)
    .first<{ id: number }>();
  if (alreadyUsed) {
    return Response.json({ error: "This upload has already been attached to a note" }, { status: 409 });
  }

  // The object store's HEAD response, not browser metadata, is authoritative.
  const limit = await checkUploadLimits(env, student.id, courseId, actualSize, true);
  if (!limit.allowed) {
    await env.noteshare_files.delete(r2Key);
    return Response.json({ error: limit.reason }, { status: 429 });
  }

  const now = new Date().toISOString();
  const inserted = await env.noteshare_db
    .prepare(
      `INSERT INTO note
        (course_id, student_id, uploader_name, week, title, r2_key, file_type,
         original_size_bytes, compressed_size_bytes, extracted_text, ocr_confidence, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       RETURNING id, course_id, student_id, uploader_name, week, title, file_type,
                 original_size_bytes, compressed_size_bytes, ocr_confidence, created_at`
    )
    .bind(
      courseId,
      student.id,
      student.name,
      week,
      title,
      r2Key,
      fileType,
      originalSize,
      actualSize,
      extractedText,
      ocrConfidence,
      now
    )
    .first<NoteRow>();

  if (!inserted) {
    return Response.json({ error: "Failed to save note" }, { status: 500 });
  }

  return Response.json(inserted, { status: 201 });
}

// GET /api/notes/:id
export async function getNote(
  request: Request,
  env: Env,
  id: number
): Promise<Response> {
  const auth = await requireStudent(request, env);
  if ("response" in auth) return auth.response;

  const row = await env.noteshare_db
    .prepare(
      `SELECT id, course_id, student_id, uploader_name, week, title, r2_key,
              file_type, original_size_bytes, compressed_size_bytes,
              extracted_text, ocr_confidence, created_at
       FROM note WHERE id = ?`
    )
    .bind(id)
    .first<NoteRow>();
  if (!row) return Response.json({ error: "Note not found" }, { status: 404 });

  const client = r2Client(env);
  const url = `${r2Endpoint(env, row.r2_key)}?X-Amz-Expires=300`;
  const signed = await client.sign(new Request(url, { method: "GET" }), {
    aws: { signQuery: true },
  });

  const { r2_key, ...rest } = row;
  return Response.json({ ...rest, download_url: signed.url });
}

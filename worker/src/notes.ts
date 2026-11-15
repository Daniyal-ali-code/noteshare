import type { Student } from "./auth";
import { requireStudent } from "./auth";
import { checkUploadLimits, logUpload } from "./limits";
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

  if (!filename || filename.length > 200) {
    return Response.json({ error: "Filename required" }, { status: 400 });
  }
  if (!contentType) {
    return Response.json({ error: "content_type required" }, { status: 400 });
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
  const r2Key = `${courseId}/${Date.now()}-${crypto.randomUUID()}-${safeName}`;

  const client = r2Client(env);
  const url = `${r2Endpoint(env, r2Key)}?X-Amz-Expires=300`;
  const signed = await client.sign(
    new Request(url, { method: "PUT", headers: { "Content-Type": contentType } }),
    { aws: { signQuery: true } }
  );

  return Response.json({ upload_url: signed.url, r2_key: r2Key });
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
  if (!title || title.length > 200) {
    return Response.json({ error: "Title required (max 200)" }, { status: 400 });
  }
  if (!["pdf", "image", "text"].includes(fileType)) {
    return Response.json({ error: "file_type must be pdf|image|text" }, { status: 400 });
  }
  if (!Number.isFinite(originalSize) || originalSize < 0) {
    return Response.json({ error: "original_size_bytes required" }, { status: 400 });
  }
  if (!Number.isFinite(compressedSize) || compressedSize < 0) {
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

  // Re-check limits with the real compressed size.
  const limit = await checkUploadLimits(env, student.id, courseId, compressedSize);
  if (!limit.allowed) {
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
      compressedSize,
      extractedText,
      ocrConfidence,
      now
    )
    .first<NoteRow>();

  if (!inserted) {
    return Response.json({ error: "Failed to save note" }, { status: 500 });
  }

  await logUpload(env, student.id, courseId, compressedSize);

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

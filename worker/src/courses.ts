import type { Student } from "./auth";
import { requireStudent } from "./auth";

interface CourseRow {
  id: number;
  code: string;
  name: string;
  term: string;
  created_by: number;
  created_at: string;
  note_count: number;
}

interface NoteRow {
  id: number;
  title: string;
  week: number | null;
  file_type: string;
  uploader_name: string;
  compressed_size_bytes: number;
  created_at: string;
}

// GET /api/courses
export async function listCourses(
  _request: Request,
  env: Env
): Promise<Response> {
  const rows = await env.noteshare_db
    .prepare(
      `SELECT c.id, c.code, c.name, c.term, c.created_by, c.created_at,
              COUNT(n.id) AS note_count
       FROM course c
       LEFT JOIN note n ON n.course_id = c.id
       GROUP BY c.id
       ORDER BY c.term DESC, c.code ASC`
    )
    .all<CourseRow>();
  return Response.json(rows.results ?? []);
}

// POST /api/courses  (idempotent on (code, term))
export async function createCourse(
  request: Request,
  env: Env
): Promise<Response> {
  const auth = await requireStudent(request, env);
  if ("response" in auth) return auth.response;
  const student: Student = auth.student;

  const body = (await request.json().catch(() => null)) as
    | { code?: unknown; name?: unknown; term?: unknown }
    | null;
  if (!body) return Response.json({ error: "Invalid JSON" }, { status: 400 });

  const code = typeof body.code === "string" ? body.code.trim() : "";
  const name = typeof body.name === "string" ? body.name.trim() : "";
  const term = typeof body.term === "string" ? body.term.trim() : "";

  if (!code || code.length > 20) {
    return Response.json(
      { error: "Course code is required (max 20 chars)" },
      { status: 400 }
    );
  }
  if (!name || name.length > 120) {
    return Response.json(
      { error: "Course name is required (max 120 chars)" },
      { status: 400 }
    );
  }
  if (!term || term.length > 40) {
    return Response.json(
      { error: "Term is required (max 40 chars)" },
      { status: 400 }
    );
  }

  const now = new Date().toISOString();

  // INSERT OR IGNORE — relies on UNIQUE(code, term).
  const insert = await env.noteshare_db
    .prepare(
      `INSERT OR IGNORE INTO course (code, name, term, created_by, created_at)
       VALUES (?, ?, ?, ?, ?)
       RETURNING id, code, name, term, created_by, created_at`
    )
    .bind(code, name, term, student.id, now)
    .first<CourseRow>();

  if (insert) {
    return Response.json(insert, { status: 201 });
  }

  // Duplicate — return existing row with 200.
  const existing = await env.noteshare_db
    .prepare(
      `SELECT id, code, name, term, created_by, created_at
       FROM course WHERE code = ? AND term = ?`
    )
    .bind(code, term)
    .first<CourseRow>();
  if (!existing) {
    return Response.json({ error: "Course conflict" }, { status: 500 });
  }
  return Response.json(existing, { status: 200 });
}

// GET /api/courses/:id
export async function getCourse(
  _request: Request,
  env: Env,
  id: number
): Promise<Response> {
  const row = await env.noteshare_db
    .prepare(
      `SELECT c.id, c.code, c.name, c.term, c.created_by, c.created_at,
              COUNT(n.id) AS note_count
       FROM course c
       LEFT JOIN note n ON n.course_id = c.id
       WHERE c.id = ?
       GROUP BY c.id`
    )
    .bind(id)
    .first<CourseRow>();
  if (!row)
    return Response.json({ error: "Course not found" }, { status: 404 });
  return Response.json(row);
}

// GET /api/courses/:id/notes?week=N
export async function listCourseNotes(
  request: Request,
  env: Env,
  id: number
): Promise<Response> {
  const exists = await env.noteshare_db
    .prepare("SELECT id FROM course WHERE id = ?")
    .bind(id)
    .first<{ id: number }>();
  if (!exists)
    return Response.json({ error: "Course not found" }, { status: 404 });

  const url = new URL(request.url);
  const weekParam = url.searchParams.get("week");
  let week: number | null = null;
  if (weekParam !== null && weekParam !== "") {
    const n = Number(weekParam);
    if (!Number.isInteger(n) || n < 0 || n > 99) {
      return Response.json({ error: "Invalid week" }, { status: 400 });
    }
    week = n;
  }

  const sql =
    week === null
      ? `SELECT id, title, week, file_type, uploader_name, compressed_size_bytes, created_at
         FROM note WHERE course_id = ? ORDER BY week ASC NULLS LAST, created_at DESC`
      : `SELECT id, title, week, file_type, uploader_name, compressed_size_bytes, created_at
         FROM note WHERE course_id = ? AND week = ? ORDER BY created_at DESC`;

  const stmt =
    week === null
      ? env.noteshare_db.prepare(sql).bind(id)
      : env.noteshare_db.prepare(sql).bind(id, week);

  const rows = await stmt.all<NoteRow>();
  return Response.json(rows.results ?? []);
}

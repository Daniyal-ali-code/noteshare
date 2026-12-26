import { requireStudent } from "./auth";

// Parse optional note-list filters without allowing unbounded search input.
export function parseNoteFilters(searchParams) {
  const weekParam = searchParams.get("week");
  const query = (searchParams.get("q") || "").trim();
  const fileType = searchParams.get("file_type") || "";

  if (weekParam !== null && weekParam !== "") {
    const week = Number(weekParam);
    if (!Number.isInteger(week) || week < 0 || week > 99) {
      return { error: "Invalid week" };
    }
    if (query.length > 100) return { error: "Search query must be 100 characters or fewer" };
    if (fileType && !["pdf", "image", "text"].includes(fileType)) {
      return { error: "Invalid file_type" };
    }
    return { week, query, fileType };
  }

  if (query.length > 100) return { error: "Search query must be 100 characters or fewer" };
  if (fileType && !["pdf", "image", "text"].includes(fileType)) {
    return { error: "Invalid file_type" };
  }
  return { week: null, query, fileType };
}

// GET /api/courses
export async function listCourses(_request, env) {
  const rows = await env.noteshare_db
    .prepare(
      `SELECT c.id, c.code, c.name, c.term, c.created_by, c.created_at,
              COUNT(n.id) AS note_count
       FROM course c
       LEFT JOIN note n ON n.course_id = c.id
       GROUP BY c.id
       ORDER BY c.term DESC, c.code ASC`
    )
    .all();
  return Response.json(rows.results ?? []);
}

// POST /api/courses (idempotent on (code, term))
export async function createCourse(request, env) {
  const auth = await requireStudent(request, env);
  if ("response" in auth) return auth.response;
  const student = auth.student;
  const body = await request.json().catch(() => null);
  if (!body) return Response.json({ error: "Invalid JSON" }, { status: 400 });

  const code = typeof body.code === "string" ? body.code.trim() : "";
  const name = typeof body.name === "string" ? body.name.trim() : "";
  const term = typeof body.term === "string" ? body.term.trim() : "";
  if (!code || code.length > 20) return Response.json({ error: "Course code is required (max 20 chars)" }, { status: 400 });
  if (!name || name.length > 120) return Response.json({ error: "Course name is required (max 120 chars)" }, { status: 400 });
  if (!term || term.length > 40) return Response.json({ error: "Term is required (max 40 chars)" }, { status: 400 });

  const now = new Date().toISOString();
  const insert = await env.noteshare_db
    .prepare(`INSERT OR IGNORE INTO course (code, name, term, created_by, created_at)
              VALUES (?, ?, ?, ?, ?)
              RETURNING id, code, name, term, created_by, created_at`)
    .bind(code, name, term, student.id, now)
    .first();
  if (insert) return Response.json(insert, { status: 201 });

  const existing = await env.noteshare_db
    .prepare("SELECT id, code, name, term, created_by, created_at FROM course WHERE code = ? AND term = ?")
    .bind(code, term)
    .first();
  if (!existing) return Response.json({ error: "Course conflict" }, { status: 500 });
  return Response.json(existing, { status: 200 });
}

// GET /api/courses/:id
export async function getCourse(_request, env, id) {
  const row = await env.noteshare_db
    .prepare(
      `SELECT c.id, c.code, c.name, c.term, c.created_by, c.created_at,
              COUNT(n.id) AS note_count
       FROM course c LEFT JOIN note n ON n.course_id = c.id
       WHERE c.id = ? GROUP BY c.id`
    )
    .bind(id)
    .first();
  if (!row) return Response.json({ error: "Course not found" }, { status: 404 });
  return Response.json(row);
}

// GET /api/courses/:id/notes?week=N&q=keyword&file_type=pdf
export async function listCourseNotes(request, env, id) {
  const exists = await env.noteshare_db
    .prepare("SELECT id FROM course WHERE id = ?")
    .bind(id)
    .first();
  if (!exists) return Response.json({ error: "Course not found" }, { status: 404 });

  const filters = parseNoteFilters(new URL(request.url).searchParams);
  if (filters.error) return Response.json({ error: filters.error }, { status: 400 });

  const conditions = ["course_id = ?"];
  const bindings = [id];
  if (filters.week !== null) {
    conditions.push("week = ?");
    bindings.push(filters.week);
  }
  if (filters.query) {
    conditions.push("LOWER(title) LIKE LOWER(?)");
    bindings.push(`%${filters.query.replace(/[\\%_]/g, "\\$&")}%`);
  }
  if (filters.fileType) {
    conditions.push("file_type = ?");
    bindings.push(filters.fileType);
  }

  const order = filters.week === null
    ? "week ASC NULLS LAST, created_at DESC"
    : "created_at DESC";
  const rows = await env.noteshare_db
    .prepare(`SELECT id, title, week, file_type, uploader_name, compressed_size_bytes, created_at
             FROM note WHERE ${conditions.join(" AND ")} ORDER BY ${order}`)
    .bind(...bindings)
    .all();
  return Response.json(rows.results ?? []);
}

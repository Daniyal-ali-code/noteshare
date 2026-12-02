import { createUploadUrl, createNote, getNote, uploadFile } from "./notes";
import type { Student } from "./auth";
import {
  normalizePhone,
  buildSessionCookie,
  clearSessionCookie,
  requireStudent,
} from "./auth";
import {
  listCourses,
  createCourse,
  getCourse,
  listCourseNotes,
} from "./courses";

const loginAttempts = new Map<string, number[]>();
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_LIMIT = 10;

function checkLoginRateLimit(request: Request): number | null {
  const ip = request.headers.get("CF-Connecting-IP");
  if (!ip) return null; // Local development may not provide Cloudflare's trusted client IP.
  const now = Date.now();
  const recent = (loginAttempts.get(ip) || []).filter((time) => now - time < LOGIN_WINDOW_MS);
  if (recent.length >= LOGIN_LIMIT) {
    loginAttempts.set(ip, recent);
    return Math.max(1, Math.ceil((recent[0] + LOGIN_WINDOW_MS - now) / 1000));
  }
  recent.push(now);
  loginAttempts.set(ip, recent);
  if (loginAttempts.size > 5000) {
    for (const [key, times] of loginAttempts) {
      if (times.every((time) => now - time >= LOGIN_WINDOW_MS)) loginAttempts.delete(key);
    }
  }
  return null;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;
    const method = request.method;

    try {
      // ---- Auth routes ----
      if (path === "/api/login" && method === "POST") {
        return await handleLogin(request, env);
      }
      if (path === "/api/logout" && method === "POST") {
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: {
            "Content-Type": "application/json",
            "Set-Cookie": clearSessionCookie(),
          },
        });
      }
      if (path === "/api/me" && method === "GET") {
        return await handleMe(request, env);
      }
      if (path === "/api/me" && method === "PATCH") {
        return await handlePatchMe(request, env);
      }

      // ---- Courses ----
      if (path === "/api/courses" && method === "GET") {
        return await listCourses(request, env);
      }
      if (path === "/api/courses" && method === "POST") {
        return await createCourse(request, env);
      }
      const courseMatch = path.match(/^\/api\/courses\/(\d+)$/);
      if (courseMatch && method === "GET") {
        return await getCourse(request, env, Number(courseMatch[1]));
      }
      const notesMatch = path.match(/^\/api\/courses\/(\d+)\/notes$/);
      if (notesMatch && method === "GET") {
        return await listCourseNotes(request, env, Number(notesMatch[1]));
      }

      // ---- Notes ----
      const uploadMatch = path.match(/^\\/api\\/notes\\/upload\\/([^/]+)$/);
      if (uploadMatch && method === "PUT") {
        return await uploadFile(request, env, uploadMatch[1]);
      }
      if (path === "/api/notes/upload-url" && method === "POST") {
        return await createUploadUrl(request, env);
      }
      if (path === "/api/notes" && method === "POST") {
        return await createNote(request, env);
      }
      const noteMatch = path.match(/^\/api\/notes\/(\d+)$/);
      if (noteMatch && method === "GET") {
        return await getNote(request, env, Number(noteMatch[1]));
      }

      // ---- Fallback ----
      return Response.json({ error: "Not found" }, { status: 404 });
    } catch (err) {
      console.error("Unhandled error:", err);
      return Response.json({ error: "Internal error" }, { status: 500 });
    }
  },
} satisfies ExportedHandler<Env>;

// ---------------- handlers ----------------

async function handleLogin(request: Request, env: Env): Promise<Response> {
  const retryAfter = checkLoginRateLimit(request);
  if (retryAfter !== null) {
    return Response.json(
      { error: "Too many login attempts. Try again later." },
      { status: 429, headers: { "Retry-After": String(retryAfter) } }
    );
  }
  if (!env.SESSION_SECRET || env.SESSION_SECRET.length < 32) {
    return Response.json({ error: "Authentication is not configured" }, { status: 503 });
  }
  const body = (await request.json().catch(() => null)) as
    | { name?: unknown; phone?: unknown }
    | null;
  if (!body) return Response.json({ error: "Invalid JSON" }, { status: 400 });

  const name = typeof body.name === "string" ? body.name.trim() : "";
  const phoneRaw = typeof body.phone === "string" ? body.phone : "";
  const phone = normalizePhone(phoneRaw);

  if (!name || name.length > 80) {
    return Response.json({ error: "Name is required" }, { status: 400 });
  }
  if (!phone || phone.length < 7 || phone.length > 20) {
    return Response.json(
      { error: "Valid phone is required" },
      { status: 400 }
    );
  }

  const now = new Date().toISOString();

  const existing = await env.noteshare_db
    .prepare("SELECT id, name, phone, banned FROM student WHERE phone = ?")
    .bind(phone)
    .first<{ id: number; name: string; phone: string; banned: number }>();

  let student: Student;
  if (existing) {
    if (existing.name.trim().toLocaleLowerCase() !== name.toLocaleLowerCase()) {
      return Response.json({ error: "Name and phone do not match an existing account" }, { status: 401 });
    }
    if (existing.banned) {
      return Response.json(
        { error: "You have been blocked" },
        { status: 403 }
      );
    }
    student = { id: existing.id, name: existing.name, phone: existing.phone };
  } else {
    const inserted = await env.noteshare_db
      .prepare(
        "INSERT INTO student (name, phone, banned, created_at) VALUES (?, ?, 0, ?) RETURNING id, name, phone"
      )
      .bind(name, phone, now)
      .first<{ id: number; name: string; phone: string }>();
    if (!inserted) {
      return Response.json(
        { error: "Failed to create student" },
        { status: 500 }
      );
    }
    student = inserted;
  }

  const cookie = await buildSessionCookie(student.id, env.SESSION_SECRET);
  return new Response(JSON.stringify(student), {
    status: 200,
    headers: {
      "Content-Type": "application/json",
      "Set-Cookie": cookie,
    },
  });
}

async function handleMe(request: Request, env: Env): Promise<Response> {
  const result = await requireStudent(request, env);
  if ("response" in result) return result.response;
  return Response.json(result.student);
}

async function handlePatchMe(request: Request, env: Env): Promise<Response> {
  const result = await requireStudent(request, env);
  if ("response" in result) return result.response;
  const student = result.student;

  const body = (await request.json().catch(() => null)) as
    | { name?: unknown; update_past_uploads?: unknown }
    | null;
  if (!body) return Response.json({ error: "Invalid JSON" }, { status: 400 });

  const name = typeof body.name === "string" ? body.name.trim() : "";
  if (!name || name.length > 80) {
    return Response.json({ error: "Name is required" }, { status: 400 });
  }
  const updatePast = body.update_past_uploads === true;

  await env.noteshare_db
    .prepare("UPDATE student SET name = ? WHERE id = ?")
    .bind(name, student.id)
    .run();

  if (updatePast) {
    await env.noteshare_db
      .prepare("UPDATE note SET uploader_name = ? WHERE student_id = ?")
      .bind(name, student.id)
      .run();
  }

  return Response.json({ id: student.id, name, phone: student.phone });
}

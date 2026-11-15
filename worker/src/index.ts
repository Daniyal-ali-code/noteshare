import type { Env, Student } from "./auth";
import {
  normalizePhone,
  buildSessionCookie,
  clearSessionCookie,
  requireStudent,
} from "./auth";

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
    return Response.json({ error: "Valid phone is required" }, { status: 400 });
  }

  const now = new Date().toISOString();

  const existing = await env.noteshare_db
    .prepare("SELECT id, name, phone, banned FROM student WHERE phone = ?")
    .bind(phone)
    .first<{ id: number; name: string; phone: string; banned: number }>();

  let student: Student;
  if (existing) {
    if (existing.banned) {
      return Response.json({ error: "You have been blocked" }, { status: 403 });
    }
    // Stored name wins; ignore the name typed on this login.
    student = { id: existing.id, name: existing.name, phone: existing.phone };
  } else {
    const inserted = await env.noteshare_db
      .prepare(
        "INSERT INTO student (name, phone, banned, created_at) VALUES (?, ?, 0, ?) RETURNING id, name, phone"
      )
      .bind(name, phone, now)
      .first<{ id: number; name: string; phone: string }>();
    if (!inserted) {
      return Response.json({ error: "Failed to create student" }, { status: 500 });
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

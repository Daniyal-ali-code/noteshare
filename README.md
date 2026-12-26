# NotesShare

A Progressive Web App (PWA) for a single university course batch. Students upload course notes (digital PDFs, photos of handwritten notes, or typed text), browse notes organized by course, and ask an AI questions answered **only** from the uploaded notes.

**Hard constraint: $0/month forever, on free tiers that require no credit card. Every design decision serves this goal.**

- GitHub: https://github.com/Daniyal-ali-code/noteshare
- Live Worker: not deployed yet
- Live Pages: not deployed yet

---

## Goals

1. **$0/month, no credit card, forever.** Every component on a permanent free tier.
2. **Low-friction identity for a course demo.** The current login uses a phone number and display name; it does not prove phone ownership.
3. **Shared storage.** Every student sees every note.
4. **Client-side heavy lifting.** Compression and OCR run in the browser.
5. **One external API.** The free LLM (Gemini or Groq) is the only outside dependency, and it fails gracefully.
6. **Multi-course.** Notes organized under courses, never a flat list.
7. **Works offline.** PWA shell cached; opened notes readable offline.

---

## Stack (all free tier, no credit card)

| Layer | Service | Free-tier limit |
|---|---|---|
| Frontend | Cloudflare Pages | 500 builds/month, 20,000 files |
| Backend | Cloudflare Workers | 100,000 req/day, 10 ms CPU/invocation |
| Database | Cloudflare D1 | 500 MB/db, 50 subrequests/invocation |
| Files | Cloudflare R2 | 10 GB/month, egress free |
| LLM | Gemini **or** Groq | free tier, no card; 10 questions/student/day in-app |

---

## Environment (verified working)

| Thing | Value |
|---|---|
| Node | v22.23.1 |
| Wrangler | 4.162.0 |
| OS | Fedora (Linux) |
| Project root | `~/projects/noteshare/` |
| Worker dir | `~/projects/noteshare/worker/` |
| Cloudflare auth | GitHub OAuth (logged in) |
| D1 database | `noteshare-db`, region APAC |
| D1 database_id | `cd2b87de-59a4-4755-a2c7-687c16994b0d` |
| D1 binding | **`noteshare_db`** → use `env.noteshare_db` |
| Local D1 file | `worker/.wrangler/state/v3/d1/` (gitignored) |

**Install quirk:** `npm create cloudflare@latest` failed with `Cannot read properties of null (reading 'edgesOut')`. Fix used: scaffold, then `cd worker && npm install --legacy-peer-deps`. Do not re-run the scaffolder.

---

## Authentication and upload security

The Worker signs session cookies with HMAC-SHA256. Sessions expire after seven days, and the `SESSION_SECRET` must be configured as a Wrangler secret with at least 32 characters:

```bash
openssl rand -base64 48 | npx wrangler secret put SESSION_SECRET
```

Login attempts are throttled per Cloudflare client IP (10 attempts per 15 minutes per Worker isolate). This in-memory throttle is best-effort and is not a globally shared rate limiter.

Note uploads are streamed through the Worker rather than sent directly to R2. Each upload URL is signed, expires after five minutes, is bound to the authenticated student and course, and can be used once. The Worker enforces a 20 MB maximum before writing the object to the `noteshare_files` R2 binding. The note-creation endpoint checks the stored object's actual size and content type instead of trusting browser-supplied size metadata.

**Important authentication limitation:** phone number and display name are self-asserted. Matching both fields is not proof that the person owns the phone number. There is no OTP, password, or institutional identity provider in this project yet. Do not use this login flow to protect private or sensitive student data until a real verification method is added.

---

## Worker language

The Cloudflare Worker and its tests use JavaScript ES modules. Run the Worker tests with `npx vitest --run` from the `worker/` directory.

---

## Repository layout

`web/` (PWA frontend) does **not** exist yet — created in Phase 2.

---

## D1 schema (already applied locally)

```sql
CREATE TABLE student (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    phone TEXT NOT NULL UNIQUE,
    banned BOOLEAN NOT NULL DEFAULT 0,
    created_at TIMESTAMP NOT NULL
);

CREATE TABLE course (
    id INTEGER PRIMARY KEY,
    code TEXT NOT NULL,
    name TEXT NOT NULL,
    term TEXT NOT NULL,
    created_by INTEGER NOT NULL REFERENCES student(id),
    created_at TIMESTAMP NOT NULL,
    UNIQUE(code, term)
);

CREATE TABLE note (
    id INTEGER PRIMARY KEY,
    course_id INTEGER NOT NULL REFERENCES course(id),
    student_id INTEGER NOT NULL REFERENCES student(id),
    uploader_name TEXT NOT NULL,
    week INTEGER,
    title TEXT NOT NULL,
    r2_key TEXT NOT NULL,
    file_type TEXT NOT NULL,
    original_size_bytes INTEGER NOT NULL,
    compressed_size_bytes INTEGER NOT NULL,
    extracted_text TEXT,
    ocr_confidence REAL,
    created_at TIMESTAMP NOT NULL
);

CREATE INDEX idx_note_course ON note(course_id);
CREATE INDEX idx_note_student ON note(student_id);
CREATE INDEX idx_course_code_term ON course(code, term);

CREATE TABLE ask_log (
    id INTEGER PRIMARY KEY,
    student_id INTEGER NOT NULL REFERENCES student(id),
    ip TEXT NOT NULL,
    asked_at TIMESTAMP NOT NULL
);
CREATE INDEX idx_ask_student_day ON ask_log(student_id, asked_at);
CREATE INDEX idx_ask_ip_day ON ask_log(ip, asked_at);


## Note discovery API

Course note listings accept optional filters that can be combined:

| Parameter | Example | Behavior |
|---|---|---|
| `week` | `?week=4` | Restricts results to week 0–99. |
| `q` | `?q=operating%20systems` | Case-insensitive partial title search (maximum 100 characters). |
| `file_type` | `?file_type=pdf` | Filters by `pdf`, `image`, or `text`. |

Example: `GET /api/courses/2/notes?week=4&q=process&file_type=pdf`.
Existing requests without filters keep the same array response. Invalid filter values return HTTP 400.

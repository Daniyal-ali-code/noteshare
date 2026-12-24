# NotesShare — Handoff Notes

Last updated: 2026-11-16

Read this file first when resuming in a new chat. It is the source of truth.

## What this is

PWA for one university course batch. Students upload notes (PDF/image/text), browse by course, ask an AI questions answered only from uploaded notes. $0/month goal on Cloudflare free tier.

GitHub: https://github.com/Daniyal-ali-code/noteshare
Live: not deployed yet.

## What WORKS right now (verified via curl against `wrangler dev`)

- Auth: login, logout, me, patch-me. Signed HMAC cookie, ban check. New phone creates student; existing phone logs in with the STORED name (typed name ignored).
- Courses: list, create (idempotent on (code,term) — 201 new, 200 existing), detail, notes-by-week.
- Notes: presigned R2 PUT upload, save metadata + extracted_text, presigned R2 GET download. Full round-trip verified.
- Safety caps: 10 uploads/student/day, 50/course/day, 500 MB/course, 2 GB/batch. Verified 429 on 11th upload.
- Tests: 8 passing (`npx vitest --run`).

## Environment facts

| Item | Value |
|---|---|
| Project root (git) | ~/projects/noteshare/ |
| Worker dir | ~/projects/noteshare/worker/ |
| Node / Wrangler | v22.23.1 / 4.162.0 |
| D1 binding | noteshare_db |
| D1 database_id | cd2b87de-59a4-4755-a2c7-687c16994b0d |
| R2 binding | noteshare_files |
| R2 bucket | noteshare-files |
| R2 signing | aws4fetch, presigned URLs, 5 min TTL |
| Tables | student, course, note, usage_log |
| Local secrets | worker/.dev.vars (gitignored) |
| Prod secrets | NOT set yet |

## Divergences from master build prompt

1. Bindings are noteshare_db and noteshare_files (not DB/NOTES_BUCKET).
2. R2 enabled WITH a credit card — violates literal "$0 no card" rule.
3. usage_log table added (upload caps).
4. POST /api/notes/upload-url requires course_id.
5. 180-day R2 lifecycle.
6. aws4fetch is a runtime dependency.
7. Budget alert ($1) and lifecycle rule set in dashboard.
8. Test command is `npx vitest --run` (plain hangs in watch mode).

## API contract (all live and tested)

Auth = signed cookie `session`. Errors return `{ "error": "..." }`.

- POST /api/login — body `{name, phone}` → 200 `{id, name, phone}` + Set-Cookie. 400 invalid, 403 banned.
- POST /api/logout — 200 `{ok:true}`, clears cookie.
- GET /api/me — 200 `{id, name, phone}`. 401 if no/expired/banned cookie.
- PATCH /api/me — body `{name, update_past_uploads?}` → 200 `{id, name, phone}`.
- GET /api/courses — 200 array of `{id, code, name, term, created_by, created_at, note_count}`.
- POST /api/courses — body `{code, name, term}` → 201 new / 200 existing. 400, 401.
- GET /api/courses/:id — 200 single course + note_count. 404.
- GET /api/courses/:id/notes?week=N — 200 array of `{id, title, week, file_type, uploader_name, compressed_size_bytes, created_at}`. 404, 400.
- POST /api/notes/upload-url — body `{filename, content_type, course_id, estimated_bytes}` → 200 `{upload_url, r2_key}`. 400, 401, 404, 429.
- POST /api/notes — body `{course_id, r2_key, week, title, file_type, original_size_bytes, compressed_size_bytes, extracted_text, ocr_confidence}` → 201 note row. 400, 401, 404, 429.
- GET /api/notes/:id — 200 note row + extracted_text + download_url. 404.

Cookie value format: `<student_id>.<hex_hmac_sha256>`.

## NOT DONE yet (next steps, in order)

- POST /api/ask — keyword extraction (top 5, stopwords removed), D1 LIKE retrieval scoped to course_id, ≤4000 char context, Gemini/Groq call, citations, rate limit 10/student/day + 100/IP/day via ask_log. ask_log table does NOT exist yet — create it first.
- /admin — Basic Auth (ADMIN_USER/ADMIN_PASS, fail-closed), delete note, merge course, ban/unban student.
- Frontend web/ — login.html, index.html, course.html, note.html, upload.html, ask.html, settings.html, manifest.json, sw.js, icons/.
- Client libs — compress.js (Canvas + justpdf-compress-wasm), ocr.js (PDF.js for digital, TrOCR for handwriting — 120 MB, ONE LINE AT A TIME).
- Seed data (scripts/seed.sql), QR (scripts/qr.py).
- Production deploy: wrangler secret put, wrangler deploy, Pages deploy, connect R2 custom domain (NOT r2.dev).

## Open risks (accepted)

- R2 API token leaked in a prior chat log. NOT rotated. Scoped to noteshare-files only. Rotate if it becomes a concern.
- R2 billing has no hard stop. Safety = limits.ts caps + $1 budget alert. Spend Management does not cover R2 yet.

## How to resume in a new chat

Paste this file, then run:

    cd ~/projects/noteshare/worker
    cat wrangler.jsonc
    ls src/ test/
    npx vitest --run
    npx wrangler d1 execute noteshare-db --local --command="SELECT name FROM sqlite_master WHERE type='table'"
    cd .. && git log --oneline -5 && git status --short

Then say: "Continue from NOT DONE — /api/ask is next."

## Landmines

- Re-running schema.sql fails on existing tables. Use CREATE TABLE IF NOT EXISTS or run individual statements.
- .dev.vars and .wrangler/ are gitignored — never commit them.
- Workers free CPU is 10ms/invocation — no heavy work in Worker.
- D1 LIKE pattern max 50 bytes — keyword extraction is MANDATORY in /api/ask.
- TrOCR is ~120 MB and reads ONE line at a time — UI must crop or warn.
- Test command is npx vitest --run.
- Worker source and tests are JavaScript; TypeScript declaration generation is not used.

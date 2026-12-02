// Self-enforced caps — the real guarantee against R2 charges.
// Cloudflare budget alerts only warn; these caps actually block.

export const LIMITS = {
  UPLOADS_PER_STUDENT_PER_DAY: 10,
  UPLOADS_PER_COURSE_PER_DAY: 50,
  BYTES_PER_COURSE: 500 * 1024 * 1024,          // 500 MB
  BYTES_PER_BATCH: 2 * 1024 * 1024 * 1024,      // 2 GB
  MAX_NOTE_BYTES: 20 * 1024 * 1024,               // 20 MB
};

interface LimitCheck {
  allowed: boolean;
  reason?: string;
}

export async function checkUploadLimits(
  env: Env,
  studentId: number,
  courseId: number,
  bytes: number,
  skipDailyUploadCount = false
): Promise<LimitCheck> {
  const dayAgo = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();

  if (!skipDailyUploadCount) {
    const studentUploads = await env.noteshare_db
      .prepare(
        `SELECT COUNT(*) as cnt FROM usage_log
         WHERE student_id = ? AND action = 'upload' AND created_at > ?`
      )
      .bind(studentId, dayAgo)
      .first<{ cnt: number }>();
    if ((studentUploads?.cnt ?? 0) >= LIMITS.UPLOADS_PER_STUDENT_PER_DAY) {
      return { allowed: false, reason: "Daily upload limit reached (10/day). Try again tomorrow." };
    }

    const courseUploads = await env.noteshare_db
      .prepare(
        `SELECT COUNT(*) as cnt FROM usage_log
         WHERE course_id = ? AND action = 'upload' AND created_at > ?`
      )
      .bind(courseId, dayAgo)
      .first<{ cnt: number }>();
    if ((courseUploads?.cnt ?? 0) >= LIMITS.UPLOADS_PER_COURSE_PER_DAY) {
      return { allowed: false, reason: "This course reached its daily upload limit (50/day). Try again tomorrow." };
    }
  }

  const courseBytes = await env.noteshare_db
    .prepare(`SELECT COALESCE(SUM(compressed_size_bytes), 0) as total FROM note WHERE course_id = ?`)
    .bind(courseId)
    .first<{ total: number }>();
  if ((courseBytes?.total ?? 0) + bytes > LIMITS.BYTES_PER_COURSE) {
    return { allowed: false, reason: "This course reached its 500 MB storage limit. Contact admin." };
  }

  const batchBytes = await env.noteshare_db
    .prepare(`SELECT COALESCE(SUM(compressed_size_bytes), 0) as total FROM note`)
    .first<{ total: number }>();
  if ((batchBytes?.total ?? 0) + bytes > LIMITS.BYTES_PER_BATCH) {
    return { allowed: false, reason: "Batch reached its 2 GB storage limit. Contact admin." };
  }

  return { allowed: true };
}

export async function logUpload(
  env: Env,
  studentId: number,
  courseId: number,
  bytes: number
): Promise<void> {
  await env.noteshare_db
    .prepare(
      `INSERT INTO usage_log (student_id, course_id, action, bytes_added, created_at)
       VALUES (?, ?, 'upload', ?, ?)`
    )
    .bind(studentId, courseId, bytes, new Date().toISOString())
    .run();
}

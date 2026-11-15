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


CREATE TABLE usage_log (
    id INTEGER PRIMARY KEY,
    student_id INTEGER NOT NULL REFERENCES student(id),
    course_id INTEGER NOT NULL REFERENCES course(id),
    action TEXT NOT NULL,
    bytes_added INTEGER NOT NULL DEFAULT 0,
    created_at TIMESTAMP NOT NULL
);
CREATE INDEX idx_usage_student_day ON usage_log(student_id, created_at);
CREATE INDEX idx_usage_course ON usage_log(course_id, created_at);

-- Office communications are deliberately isolated from customer support.
CREATE TABLE office_tickets (
  id TEXT PRIMARY KEY,
  subject TEXT NOT NULL,
  created_by TEXT NOT NULL REFERENCES users(id),
  request_id TEXT REFERENCES requests(id),
  assigned_to TEXT NOT NULL REFERENCES users(id),
  status TEXT NOT NULL CHECK (status IN ('open','closed')),
  revision INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX office_tickets_assignee_idx ON office_tickets(assigned_to, status, updated_at);
CREATE TABLE office_ticket_members (
  ticket_id TEXT NOT NULL REFERENCES office_tickets(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id),
  PRIMARY KEY (ticket_id, user_id)
);
CREATE INDEX office_ticket_members_user_idx ON office_ticket_members(user_id, ticket_id);
CREATE TABLE office_ticket_events (
  id TEXT PRIMARY KEY,
  ticket_id TEXT NOT NULL REFERENCES office_tickets(id) ON DELETE CASCADE,
  actor_id TEXT NOT NULL REFERENCES users(id),
  kind TEXT NOT NULL CHECK (kind IN ('message','forward','approved','returned','closed','reopened')),
  sequence INTEGER NOT NULL,
  body TEXT NOT NULL,
  target_id TEXT REFERENCES users(id),
  created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX office_ticket_events_ticket_idx ON office_ticket_events(ticket_id, sequence);
CREATE TABLE office_announcements (
  id TEXT PRIMARY KEY,
  author_id TEXT NOT NULL REFERENCES users(id),
  source TEXT NOT NULL CHECK (source IN ('management','technical')),
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX office_announcements_created_idx ON office_announcements(created_at, id);

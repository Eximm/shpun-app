import { randomUUID } from "node:crypto";
import { linkDb } from "../../shared/linkdb/db.js";

export const MAX_USER_EMAILS = 3;
// Shared across sessions and API processes. No SHM transaction is held over HTTP.
linkDb.exec(`CREATE TABLE IF NOT EXISTS app_email_mutation_locks (
  user_id INTEGER PRIMARY KEY, token TEXT NOT NULL, expires_at INTEGER NOT NULL
)`);

export async function withEmailMutation<T>(userId: number, work: () => Promise<T>): Promise<T | null> {
  if (!Number.isSafeInteger(userId) || userId <= 0) throw new Error("email_owner_unavailable");
  const token = randomUUID(), now = Date.now();
  const acquired = linkDb.prepare(`INSERT INTO app_email_mutation_locks(user_id, token, expires_at) VALUES (?, ?, ?)
    ON CONFLICT(user_id) DO UPDATE SET token=excluded.token, expires_at=excluded.expires_at
    WHERE app_email_mutation_locks.expires_at < ?`).run(userId, token, now + 600000, now);
  if (!acquired.changes) return null;
  try { return await work(); }
  finally { linkDb.prepare("DELETE FROM app_email_mutation_locks WHERE user_id=? AND token=?").run(userId, token); }
}

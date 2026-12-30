// FILE: api/src/shared/linkdb/serviceNamesRepo.ts
// Names the owner gives to services in the cabinet. For display only: billing keeps its own plan name.
// Shpun Easy reads this table (read-only), so the columns are part of the contract with it.
import { linkDb } from "./db.js";

linkDb.exec(`
CREATE TABLE IF NOT EXISTS service_names (
  owner      INTEGER NOT NULL,
  usi        INTEGER NOT NULL,
  name       TEXT NOT NULL,
  updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
  PRIMARY KEY (owner, usi)
);
`);

export const SERVICE_NAME_MAX = 40;
const FORBIDDEN = /[\p{Cc}\p{Cs}\p{Zl}\p{Zp}\u200e\u200f\u202a-\u202e\u2066-\u2069]/u;

/** Trimmed name, null to go back to the plan name, undefined when it is not acceptable. */
export function normalizeServiceName(raw: unknown): string | null | undefined {
  if (raw === null) return null;
  if (typeof raw !== "string") return undefined;
  const name = raw.trim();
  if (!name) return null;
  return Array.from(name).length > SERVICE_NAME_MAX || FORBIDDEN.test(name) ? undefined : name;
}

const listStmt = linkDb.prepare("SELECT usi, name FROM service_names WHERE owner = ?");
const saveStmt = linkDb.prepare(`
  INSERT INTO service_names (owner, usi, name) VALUES (?, ?, ?)
  ON CONFLICT(owner, usi) DO UPDATE SET name = excluded.name, updated_at = unixepoch()
`);
const deleteStmt = linkDb.prepare("DELETE FROM service_names WHERE owner = ? AND usi = ?");

export function listServiceNames(owner: number): Map<number, string> {
  return new Map((listStmt.all(owner) as { usi: number; name: string }[]).map((r) => [r.usi, r.name]));
}

export function setServiceName(owner: number, usi: number, name: string | null) {
  if (name === null) deleteStmt.run(owner, usi);
  else saveStmt.run(owner, usi, name);
}

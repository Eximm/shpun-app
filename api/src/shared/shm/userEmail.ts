import { shmGetUserEmail } from "./shmClient.js";

export type UserEmail = {
  email: string;
  emailVerified: boolean | null;
};

function extractEmail(payload: any): string | null {
  const candidates = [
    payload?.email, payload?.data?.email,
    payload?.data?.[0]?.email, payload?.data?.[0]?.login2,
  ];
  for (const candidate of candidates) {
    const email = String(candidate ?? "").trim().toLowerCase();
    if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return email;
  }
  return null;
}

function extractVerified(payload: any): boolean | null {
  const fields = ["email_verified", "emailVerified", "verified", "is_verified", "isVerified", "email_confirmed", "emailConfirmed"];
  for (const row of [payload, payload?.data, payload?.data?.[0]]) {
    for (const field of fields) {
      const value = row?.[field];
      const normalized = String(value ?? "").trim().toLowerCase();
      if (["1", "true", "yes", "on", "enabled"].includes(normalized)) return true;
      if (["0", "false", "no", "off", "disabled"].includes(normalized)) return false;
    }
  }
  return null;
}

/** Shared by profile, confirmation and order eligibility. SHM returns primary first. */
export async function readUserEmails(sessionId: string): Promise<UserEmail[]> {
  const response = await shmGetUserEmail(sessionId);
  if (!response.ok) throw new Error("shm_email_get_failed");
  const rows: any[] = Array.isArray(response.json?.data)
    ? response.json.data : [response.json?.data ?? response.json];
  const emails = rows.flatMap((row): UserEmail[] => {
    const email = extractEmail(row);
    return email ? [{ email, emailVerified: extractVerified(row) }] : [];
  });
  return emails.sort((a, b) => Number(b.emailVerified === true) - Number(a.emailVerified === true));
}

export async function readCurrentEmail(sessionId: string): Promise<{
  email: string | null;
  emailVerified: boolean | null;
}> {
  const emails = await readUserEmails(sessionId);
  return emails[0] ?? { email: null, emailVerified: null };
}

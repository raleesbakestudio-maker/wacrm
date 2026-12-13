import type { AccountMember } from "@/types";

const CACHE_TTL_MS = 60_000;

let cachedMembers: AccountMember[] | null = null;
let cachedAt = 0;
let inflight: Promise<AccountMember[]> | null = null;

/**
 * Fetch and cache account members in memory for 60s so navigating
 * between Inbox, Contacts, and Settings avoids redundant API round-trips.
 */
export async function getCachedAccountMembers(
  forceRefresh = false,
): Promise<AccountMember[]> {
  const now = Date.now();
  if (!forceRefresh && cachedMembers && now - cachedAt < CACHE_TTL_MS) {
    return cachedMembers;
  }

  if (inflight && !forceRefresh) {
    return inflight;
  }

  inflight = fetch("/api/account/members", { cache: "no-store" })
    .then(async (res) => {
      if (!res.ok) return cachedMembers ?? [];
      const data = (await res.json().catch(() => null)) as {
        members?: AccountMember[];
      } | null;
      const list = data?.members ?? [];
      cachedMembers = list;
      cachedAt = Date.now();
      return list;
    })
    .catch(() => cachedMembers ?? [])
    .finally(() => {
      inflight = null;
    });

  return inflight;
}

export function invalidateAccountMembersCache(): void {
  cachedMembers = null;
  cachedAt = 0;
}

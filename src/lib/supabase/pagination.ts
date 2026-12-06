import type { SupabaseClient } from '@supabase/supabase-js';
import type { Contact } from '@/types';

const PAGE_SIZE = 1000;
const ID_CHUNK_SIZE = 150;

/**
 * Fetches all rows from a Supabase query by paginating in 1,000-row chunks,
 * bypassing PostgREST's default 1,000-row cap.
 */
export async function fetchAllPages<T>(
  queryPage: (
    from: number,
    to: number,
  ) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>,
): Promise<T[]> {
  const all: T[] = [];
  for (let offset = 0; offset < 50_000; offset += PAGE_SIZE) {
    const { data, error } = await queryPage(offset, offset + PAGE_SIZE - 1);
    if (error) throw new Error(error.message);
    const rows = data ?? [];
    all.push(...rows);
    if (rows.length < PAGE_SIZE) break;
  }
  return all;
}

export const DEFAULT_CHUNK_SIZE = 150;

/**
 * Runs a query over an array of keys in small chunks (default 150) so large
 * `.in(...)` filters never exceed PostgREST/Vercel GET URL length limits.
 */
export async function fetchInChunks<T, K>(
  items: K[],
  queryChunk: (chunk: K[]) => Promise<T[]>,
  chunkSize = DEFAULT_CHUNK_SIZE,
): Promise<T[]> {
  if (items.length === 0) return [];
  const chunks: K[][] = [];
  for (let i = 0; i < items.length; i += chunkSize) {
    chunks.push(items.slice(i, i + chunkSize));
  }
  const results = await Promise.all(chunks.map(queryChunk));
  return results.flat();
}

/**
 * Fetches contacts by ID in 150-UUID chunks so large audiences (1,899+ contacts)
 * never exceed PostgREST/Vercel GET URL length limits (414 URI Too Long).
 */
export async function fetchContactsInChunks(
  supabase: SupabaseClient,
  contactIds: string[],
): Promise<Contact[]> {
  return fetchInChunks(contactIds, async (chunk) => {
    const { data, error } = await supabase
      .from('contacts')
      .select('*')
      .in('id', chunk);
    if (error) throw new Error(`Failed to fetch contacts: ${error.message}`);
    return (data ?? []) as Contact[];
  });
}

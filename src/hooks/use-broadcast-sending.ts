'use client';

import { useState } from 'react';
import { createClient } from '@/lib/supabase/client';
import { fetchAllPages, fetchContactsInChunks, fetchInChunks } from '@/lib/supabase/pagination';
import { Contact, MessageTemplate } from '@/types';
import { sanitizePhoneForMeta } from '@/lib/whatsapp/phone-utils';
import { renderTemplateBody } from '@/lib/whatsapp/template-render';

export type CustomFieldOperator = 'is' | 'is_not' | 'contains';

export interface CustomFieldFilter {
  fieldId: string;
  operator: CustomFieldOperator;
  value: string;
}

export interface AudienceConfig {
  type: 'all' | 'tags' | 'custom_field' | 'csv';
  tagIds?: string[];
  customField?: CustomFieldFilter;
  csvContacts?: { phone: string; name?: string }[];
  /** Contacts carrying any of these tags are subtracted from the result. */
  excludeTagIds?: string[];
}

/**
 * Variable mapping — each template placeholder (by key, usually "1",
 * "2", …) is resolved at send time. `field` maps to a built-in contact
 * field (name/phone/email/company); `custom_field` maps to a
 * contact_custom_values.value row keyed by the custom_fields.id stored
 * in `value`.
 */
export type VariableMapping =
  | { type: 'static'; value: string }
  | { type: 'field'; value: string }
  | { type: 'custom_field'; value: string };

export interface BroadcastPayload {
  name: string;
  template: MessageTemplate;
  audience: AudienceConfig;
  variables: Record<string, VariableMapping>;
  button_flows?: Record<string, string>;
  scheduled_at?: string | null;
}

export interface UseBroadcastSendingReturn {
  createAndSendBroadcast: (payload: BroadcastPayload) => Promise<string>;
  sendScheduledBroadcastNow: (broadcastId: string) => Promise<void>;
  isProcessing: boolean;
  progress: number;
}

/**
 * Render template body text by replacing {{1}}, {{2}}, etc. with resolved parameter values.
 */
export { renderTemplateBody } from '@/lib/whatsapp/template-render';

/**
 * Meta rate-limit buffer. 10 per batch + 1 s pause matches the spec
 * and keeps us comfortably under Meta's per-phone-number messaging
 * rate so a large broadcast never trips the upstream limiter.
 */
const SEND_BATCH_SIZE = 10;
const SEND_BATCH_DELAY_MS = 1000;

/** `broadcast_recipients` inserts are independent of the send rate. */
const INSERT_BATCH_SIZE = 200;

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

interface BroadcastApiResult {
  phone: string;
  status: 'sent' | 'failed';
  whatsapp_message_id?: string;
  error?: string;
}

/** contactId → (customFieldId → value). */
type CustomValueIndex = Map<string, Map<string, string>>;

/**
 * Per-contact resolution of custom-field placeholders. Static and
 * built-in-field mappings resolve synchronously; custom fields read
 * from a pre-built index to avoid N+1 queries during the send loop.
 */
export function resolveVariables(
  variables: Record<string, VariableMapping>,
  contact: Contact,
  customValues?: Map<string, string>,
): string[] {
  // Keys are typically "1","2",... — numeric-aware sort keeps
  // {{1}} before {{10}}.
  const keys = Object.keys(variables).sort((a, b) => {
    const an = Number(a);
    const bn = Number(b);
    if (Number.isFinite(an) && Number.isFinite(bn)) return an - bn;
    return a.localeCompare(b);
  });

  return keys.map((key) => {
    const v = variables[key];
    if (v.type === 'static') return v.value;

    if (v.type === 'field') {
      const fieldMap: Record<string, string | undefined> = {
        name: contact.name,
        phone: contact.phone,
        email: contact.email,
        company: contact.company,
      };
      return fieldMap[v.value] ?? '';
    }

    // custom_field
    return customValues?.get(v.value) ?? '';
  });
}

/**
 * Bulk-fetch contact_custom_values for a set of contacts. Returns an
 * index keyed by contact_id → field_id → value.
 */
async function fetchCustomValueIndex(
  supabase: ReturnType<typeof createClient>,
  contactIds: string[],
): Promise<CustomValueIndex> {
  const index: CustomValueIndex = new Map();
  if (contactIds.length === 0) return index;

  const rows = await fetchInChunks(contactIds, async (slice) => {
    const { data } = await supabase
      .from('contact_custom_values')
      .select('contact_id, custom_field_id, value')
      .in('contact_id', slice);
    return data ?? [];
  });

  for (const row of rows) {
    const bucket = index.get(row.contact_id) ?? new Map<string, string>();
    bucket.set(row.custom_field_id, row.value ?? '');
    index.set(row.contact_id, bucket);
  }
  return index;
}

/**
 * Pre-resolves or creates conversations in chunked batches so large audiences
 * never exceed GET URL length limits or PostgREST payload limits.
 */
async function resolveConversationsForContacts(
  supabase: ReturnType<typeof createClient>,
  accountId: string | undefined,
  userId: string,
  contactIds: string[],
): Promise<Map<string, string>> {
  const convMap = new Map<string, string>();
  if (!accountId || contactIds.length === 0) return convMap;

  const existingConvs = await fetchInChunks(contactIds, async (chunk) => {
    const { data } = await supabase
      .from('conversations')
      .select('id, contact_id')
      .eq('account_id', accountId)
      .in('contact_id', chunk);
    return data ?? [];
  });

  for (const c of existingConvs) {
    convMap.set(c.contact_id, c.id);
  }

  const missingCids = contactIds.filter((cid) => !convMap.has(cid));
  for (let i = 0; i < missingCids.length; i += INSERT_BATCH_SIZE) {
    const chunk = missingCids.slice(i, i + INSERT_BATCH_SIZE);
    const newConvs = chunk.map((cid) => ({
      account_id: accountId,
      user_id: userId,
      contact_id: cid,
      status: 'open',
    }));
    const { data: createdConvs } = await supabase
      .from('conversations')
      .upsert(newConvs, { onConflict: 'account_id,contact_id' })
      .select('id, contact_id');

    for (const c of createdConvs ?? []) {
      convMap.set(c.contact_id, c.id);
    }
  }

  return convMap;
}

export function useBroadcastSending(): UseBroadcastSendingReturn {
  const supabase = createClient();
  const [isProcessing, setIsProcessing] = useState(false);
  const [progress, setProgress] = useState(0);

  async function resolveAudience(audience: AudienceConfig): Promise<Contact[]> {
    const supabase = createClient();

    let contacts: Contact[] = [];

    if (audience.type === 'all') {
      contacts = await fetchAllPages<Contact>((from, to) =>
        supabase.from('contacts').select('*').range(from, to),
      );
    } else if (
      audience.type === 'tags' &&
      audience.tagIds &&
      audience.tagIds.length > 0
    ) {
      const tagIds = audience.tagIds;
      const contactTags = await fetchAllPages<{ contact_id: string }>((from, to) =>
        supabase
          .from('contact_tags')
          .select('contact_id')
          .in('tag_id', tagIds)
          .range(from, to),
      );

      if (contactTags.length > 0) {
        const uniqueContactIds = [
          ...new Set(contactTags.map((ct) => ct.contact_id)),
        ];
        contacts = await fetchContactsInChunks(supabase, uniqueContactIds);
      }
    } else if (audience.type === 'custom_field' && audience.customField) {
      contacts = await resolveCustomFieldAudience(supabase, audience.customField);
    } else if (audience.type === 'csv' && audience.csvContacts) {
      contacts = await upsertCsvContacts(supabase, audience.csvContacts);
    }

    // Apply exclude tags (works across all contact-derived audience
    // types). CSV contacts are synthetic so exclusion doesn't apply.
    if (audience.excludeTagIds && audience.excludeTagIds.length > 0) {
      const exIds = audience.excludeTagIds;
      const excludeRows = await fetchAllPages<{ contact_id: string }>((from, to) =>
        supabase
          .from('contact_tags')
          .select('contact_id')
          .in('tag_id', exIds)
          .range(from, to),
      );
      const excludedIds = new Set(excludeRows.map((r) => r.contact_id));
      contacts = contacts.filter((c) => !excludedIds.has(c.id));
    }

    // Always exclude contacts tagged "Opted Out" to comply with Meta WhatsApp Policy
    const { data: optedOutTags } = await supabase
      .from('tags')
      .select('id')
      .ilike('name', '%opted out%');
    if (optedOutTags && optedOutTags.length > 0) {
      const optedOutTagIds = optedOutTags.map((t) => t.id);
      const optedOutRows = await fetchAllPages<{ contact_id: string }>((from, to) =>
        supabase
          .from('contact_tags')
          .select('contact_id')
          .in('tag_id', optedOutTagIds)
          .range(from, to),
      );
      const optedOutIds = new Set(optedOutRows.map((r) => r.contact_id));
      contacts = contacts.filter((c) => !optedOutIds.has(c.id));
    }

    // De-duplicate contacts by normalized phone so contacts with multiple tags
    // or duplicate contact entries never receive the broadcast message twice.
    const seenPhones = new Set<string>();
    contacts = contacts.filter((c) => {
      const norm = sanitizePhoneForMeta(c.phone) || c.id;
      if (seenPhones.has(norm)) return false;
      seenPhones.add(norm);
      return true;
    });

    return contacts;
  }

  /**
   * CSV uploads arrive as raw phone/name pairs, not DB rows. Before we
   * can insert broadcast_recipients (whose contact_id FKs contacts.id),
   * we need real contacts.id UUIDs. So: look up each CSV phone in the
   * caller's contacts table; insert any that don't exist; return the
   * resolved set.
   *
   * Pre-existing implementation synthesized `csv-N` strings as
   * contact_id, which failed the UUID cast on insert — every CSV
   * broadcast silently created zero recipients.
   */
  async function upsertCsvContacts(
    supabase: ReturnType<typeof createClient>,
    csvRows: { phone: string; name?: string }[],
  ): Promise<Contact[]> {
    if (csvRows.length === 0) return [];

    const {
      data: { session },
    } = await supabase.auth.getSession();
    const user = session?.user;
    if (!user) {
      throw new Error('You are not signed in.');
    }

    // De-duplicate by phone within the CSV (users can paste duplicates).
    const uniqueByPhone = new Map<string, { phone: string; name?: string }>();
    for (const row of csvRows) {
      if (row.phone) uniqueByPhone.set(row.phone, row);
    }
    const phones = [...uniqueByPhone.keys()];

    // Chunked lookup of existing contacts by phone so large CSVs don't exceed URL limits.
    const existing = await fetchInChunks(phones, async (chunk) => {
      const { data, error: lookupErr } = await supabase
        .from('contacts')
        .select('*')
        .eq('user_id', user.id)
        .in('phone', chunk);
      if (lookupErr) {
        throw new Error(`Failed to look up CSV contacts: ${lookupErr.message}`);
      }
      return (data ?? []) as Contact[];
    });

    const byPhone = new Map<string, Contact>();
    for (const c of (existing ?? []) as Contact[]) {
      if (c.phone) byPhone.set(c.phone, c);
    }

    const { data: profile } = await supabase
      .from('profiles')
      .select('account_id')
      .eq('user_id', user.id)
      .maybeSingle();

    // Insert only missing contacts, in one batch per 200 rows (PostgREST
    // has a default payload cap — 200 keeps individual requests small).
    const missing = phones
      .filter((p) => !byPhone.has(p))
      .map((phone) => ({
        user_id: user.id,
        account_id: profile?.account_id,
        phone,
        name: uniqueByPhone.get(phone)?.name ?? null,
      }));

    const INSERT_CHUNK = 200;
    for (let i = 0; i < missing.length; i += INSERT_CHUNK) {
      const chunk = missing.slice(i, i + INSERT_CHUNK);
      const { data: inserted, error: insertErr } = await supabase
        .from('contacts')
        .insert(chunk)
        .select();
      if (insertErr) {
        throw new Error(`Failed to create CSV contacts: ${insertErr.message}`);
      }
      for (const c of (inserted ?? []) as Contact[]) {
        if (c.phone) byPhone.set(c.phone, c);
      }
    }

    // Preserve input order so analytics roughly matches the CSV order.
    return phones
      .map((p) => byPhone.get(p))
      .filter((c): c is Contact => Boolean(c));
  }

  async function resolveCustomFieldAudience(
    supabase: ReturnType<typeof createClient>,
    filter: CustomFieldFilter,
  ): Promise<Contact[]> {
    const { fieldId, operator, value } = filter;

    const matches = await fetchAllPages<{ contact_id: string }>((from, to) => {
      let query = supabase
        .from('contact_custom_values')
        .select('contact_id')
        .eq('custom_field_id', fieldId);

      if (operator === 'is') query = query.eq('value', value);
      else if (operator === 'is_not') query = query.neq('value', value);
      else if (operator === 'contains') query = query.ilike('value', `%${value}%`);

      return query.range(from, to);
    });

    const contactIds = [...new Set(matches.map((m) => m.contact_id))];
    if (contactIds.length === 0) return [];

    return fetchContactsInChunks(supabase, contactIds);
  }

  async function createAndSendBroadcast(payload: BroadcastPayload): Promise<string> {
    setIsProcessing(true);
    setProgress(0);

    const supabase = createClient();

    try {
      // ── Step 0: Resolve current user ──────────────────────────────
      // broadcasts.user_id is NOT NULL + guarded by RLS
      // (auth.uid() = user_id). Without this, the INSERT below was
      // silently failing with 23502 / 42501 — the wizard would
      // no-op with no feedback.
      const {
        data: { session },
      } = await supabase.auth.getSession();
      const user = session?.user;
      if (!user) {
        throw new Error('You are not signed in.');
      }

      // ── Step 1: Resolve audience contacts ─────────────────────────
      setProgress(5);
      const contacts = await resolveAudience(payload.audience);

      if (contacts.length === 0) {
        throw new Error('No contacts found for this audience.');
      }

      // ── Step 2: Create broadcast row ──────────────────────────────
      setProgress(10);
      const { data: profile } = await supabase
        .from('profiles')
        .select('account_id')
        .eq('user_id', user.id)
        .maybeSingle();

      const isScheduled = Boolean(payload.scheduled_at);
      const initialStatus = isScheduled ? 'scheduled' : 'sending';
      let lastLockRefresh = Date.now();

      const { data: broadcast, error: broadcastError } = await supabase
        .from('broadcasts')
        .insert({
          user_id: user.id,
          account_id: profile?.account_id,
          name: payload.name,
          template_name: payload.template.name,
          template_language: payload.template.language ?? 'en_US',
          template_variables: payload.variables,
          button_flows: payload.button_flows || {},
          audience_filter: {
            type: payload.audience.type,
            tagIds: payload.audience.tagIds,
            customField: payload.audience.customField,
            excludeTagIds: payload.audience.excludeTagIds,
          },
          status: initialStatus,
          cron_locked_at: isScheduled ? null : new Date().toISOString(),
          scheduled_at: payload.scheduled_at || null,
          total_recipients: contacts.length,
          sent_count: 0,
          delivered_count: 0,
          read_count: 0,
          replied_count: 0,
          failed_count: 0,
        })
        .select()
        .single();

      if (broadcastError || !broadcast) {
        throw new Error(
          `Failed to create broadcast: ${broadcastError?.message ?? 'unknown error'}`,
        );
      }

      // ── Step 3: Insert recipient rows ─────────────────────────────
      setProgress(20);
      const recipientRows = contacts.map((contact) => ({
        broadcast_id: broadcast.id,
        contact_id: contact.id,
        status: 'pending' as const,
      }));

      for (let i = 0; i < recipientRows.length; i += INSERT_BATCH_SIZE) {
        const batch = recipientRows.slice(i, i + INSERT_BATCH_SIZE);
        const { error: recipientError } = await supabase
          .from('broadcast_recipients')
          .insert(batch);
        if (recipientError) {
          await supabase
            .from('broadcasts')
            .update({
              status: 'failed',
              failed_count: contacts.length,
            })
            .eq('id', broadcast.id);
          throw new Error(
            `Failed to insert recipient batch ${i / INSERT_BATCH_SIZE + 1}: ${recipientError.message}`,
          );
        }
      }

      // If scheduled for later, stop here and return broadcast ID
      if (isScheduled) {
        setProgress(100);
        return broadcast.id;
      }

      // ── Step 4: Fetch recipients (joined contact) + preload custom values
      setProgress(30);
      const recipients = await fetchAllPages<
        Record<string, unknown> & { id: string; contact?: Contact | null }
      >((from, to) =>
        supabase
          .from('broadcast_recipients')
          .select('*, contact:contacts(*)')
          .eq('broadcast_id', broadcast.id)
          .range(from, to),
      );

      const contactIds = recipients
        .map((r) => r.contact?.id)
        .filter((id): id is string => Boolean(id));
      const customValueIndex = await fetchCustomValueIndex(
        supabase,
        contactIds,
      );

      // Pre-resolve or create conversations for all contacts for INBOX CHAT SYNC
      const convMap = await resolveConversationsForContacts(
        supabase,
        profile?.account_id,
        user.id,
        contactIds,
      );

      let failedCount = 0;
      const totalRecipients = recipients.length;

      for (let i = 0; i < recipients.length; i += SEND_BATCH_SIZE) {
        const rawBatch = recipients.slice(i, i + SEND_BATCH_SIZE);

        // Atomically claim rows ('pending' -> 'sending') so no other worker/cron can send duplicates.
        const rawIds = rawBatch.map((r) => r.id);
        const { data: claimedRows } = await supabase
          .from('broadcast_recipients')
          .update({ status: 'sending' })
          .in('id', rawIds)
          .eq('status', 'pending')
          .select('id');
        const claimedSet = new Set((claimedRows ?? []).map((r) => r.id));
        const batch = rawBatch.filter((r) => claimedSet.has(r.id));

        if (batch.length === 0) continue;

        const apiRecipients = batch
          .filter((r) => r.contact?.phone)
          .map((r) => ({
            phone: r.contact!.phone as string,
            params: r.contact
              ? resolveVariables(
                  payload.variables,
                  r.contact,
                  customValueIndex.get(r.contact.id),
                )
              : [],
          }));

        if (apiRecipients.length === 0) continue;

        try {
          const res = await fetch('/api/whatsapp/broadcast', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              recipients: apiRecipients,
              template_name: payload.template.name,
              template_language: payload.template.language ?? 'en_US',
              is_batch: true,
            }),
          });

          const data = await res.json();

          if (!res.ok) {
            throw new Error(data.error || 'Broadcast API request failed');
          }

          const resultsByPhone = new Map<string, BroadcastApiResult>();
          for (const r of (data.results ?? []) as BroadcastApiResult[]) {
            resultsByPhone.set(r.phone, r);
          }

          const messageInserts: {
            conversation_id: string;
            sender_type: 'agent';
            content_type: 'template';
            content_text: string;
            template_name: string;
            message_id: string;
            status: 'sent';
          }[] = [];
          const convUpdates: { id: string; last_message_text: string; last_message_at: string }[] = [];

          for (const recipient of batch) {
            const phone = recipient.contact?.phone;
            const result = phone ? resultsByPhone.get(phone) : undefined;

            if (!result) {
              failedCount++;
              await supabase
                .from('broadcast_recipients')
                .update({
                  status: 'failed',
                  error_message: 'No phone number on contact',
                })
                .eq('id', recipient.id);
              continue;
            }

            if (result.status === 'sent') {
              await supabase
                .from('broadcast_recipients')
                .update({
                  status: 'sent',
                  sent_at: new Date().toISOString(),
                  whatsapp_message_id: result.whatsapp_message_id ?? null,
                  error_message: null,
                })
                .eq('id', recipient.id);

              // INBOX CHAT SYNC:
              const convId = recipient.contact ? convMap.get(recipient.contact.id) : null;
              if (convId && result.whatsapp_message_id) {
                const params = recipient.contact
                  ? resolveVariables(
                      payload.variables,
                      recipient.contact,
                      customValueIndex.get(recipient.contact.id),
                    )
                  : [];
                const rendered = renderTemplateBody(payload.template.body_text, params);
                messageInserts.push({
                  conversation_id: convId,
                  sender_type: 'agent',
                  content_type: 'template',
                  content_text: rendered,
                  template_name: payload.template.name,
                  message_id: result.whatsapp_message_id,
                  status: 'sent',
                });
                convUpdates.push({
                  id: convId,
                  last_message_text: rendered,
                  last_message_at: new Date().toISOString(),
                });
              }
            } else {
              failedCount++;
              await supabase
                .from('broadcast_recipients')
                .update({
                  status: 'failed',
                  error_message: result.error ?? 'Unknown error',
                })
                .eq('id', recipient.id);
            }
          }

          if (messageInserts.length > 0) {
            await supabase.from('messages').insert(messageInserts);
            await Promise.all(
              convUpdates.map((cu) =>
                supabase
                  .from('conversations')
                  .update({
                    last_message_text: cu.last_message_text,
                    last_message_at: cu.last_message_at,
                    updated_at: cu.last_message_at,
                  })
                  .eq('id', cu.id),
              ),
            );
          }
        } catch (err) {
          for (const recipient of batch) {
            failedCount++;
            await supabase
              .from('broadcast_recipients')
              .update({
                status: 'failed',
                error_message: err instanceof Error ? err.message : 'Unknown error',
              })
              .eq('id', recipient.id);
          }
        }

        const progressPct =
          30 + Math.round(((i + batch.length) / totalRecipients) * 60);
        setProgress(progressPct);

        // Keep cron_locked_at fresh so the background cron never steals an active browser send.
        if (Date.now() - lastLockRefresh >= 15_000) {
          lastLockRefresh = Date.now();
          await supabase
            .from('broadcasts')
            .update({ cron_locked_at: new Date().toISOString() })
            .eq('id', broadcast.id);
        }

        if (i + SEND_BATCH_SIZE < recipients.length) {
          await sleep(SEND_BATCH_DELAY_MS);
        }
      }

      // ── Step 5: Finalize status ───────────────────────────────────
      setProgress(95);
      const finalStatus = failedCount === totalRecipients ? 'failed' : 'sent';
      await supabase
        .from('broadcasts')
        .update({ status: finalStatus, cron_locked_at: null })
        .eq('id', broadcast.id);

      setProgress(100);
      return broadcast.id;
    } finally {
      setIsProcessing(false);
    }
  }

  /**
   * Launch a scheduled broadcast immediately on demand.
   */
  async function sendScheduledBroadcastNow(broadcastId: string): Promise<void> {
    setIsProcessing(true);
    setProgress(10);
    try {
      const {
        data: { session },
      } = await supabase.auth.getSession();
      const user = session?.user;
      if (!user) throw new Error('Not authenticated');

      const { data: profile } = await supabase
        .from('profiles')
        .select('account_id')
        .eq('user_id', user.id)
        .maybeSingle();

      const { data: broadcast, error: bErr } = await supabase
        .from('broadcasts')
        .select('*')
        .eq('id', broadcastId)
        .single();

      if (bErr || !broadcast) throw new Error('Broadcast not found');

      // Fetch template
      const { data: templateRow } = await supabase
        .from('message_templates')
        .select('*')
        .eq('name', broadcast.template_name)
        .maybeSingle();

      const templateBody = templateRow?.body_text ?? '';

      // Atomically claim the broadcast so the server cron and browser never send in parallel.
      const nowIso = new Date().toISOString();
      const fiveMinAgoIso = new Date(Date.now() - 5 * 60 * 1000).toISOString();
      const { data: claimed } = await supabase
        .from('broadcasts')
        .update({ status: 'sending', cron_locked_at: nowIso })
        .eq('id', broadcastId)
        .or(`cron_locked_at.is.null,cron_locked_at.lte.${fiveMinAgoIso}`)
        .select('id')
        .maybeSingle();

      if (!claimed) {
        throw new Error('This broadcast is already being sent in the background.');
      }

      let lastLockRefresh = Date.now();

      setProgress(30);

      // Fetch recipients (paginated past 1,000-row Supabase cap)
      const typedRecipients = await fetchAllPages<
        Record<string, unknown> & {
          id: string;
          status?: string;
          contact?: Contact | null;
        }
      >((from, to) =>
        supabase
          .from('broadcast_recipients')
          .select('*, contact:contacts(*)')
          .eq('broadcast_id', broadcastId)
          .range(from, to),
      );

      // Filter out recipients who already received the message or are currently sending
      const pendingRecipients = typedRecipients.filter(
        (r) => !['sent', 'delivered', 'read', 'replied', 'sending'].includes(r.status as string)
      );

      if (pendingRecipients.length === 0) {
        // All recipients were already sent!
        await supabase
          .from('broadcasts')
          .update({ status: 'sent', cron_locked_at: null, updated_at: new Date().toISOString() })
          .eq('id', broadcastId);
        setProgress(100);
        setIsProcessing(false);
        return;
      }

      const contactIds = pendingRecipients
        .map((r) => r.contact?.id)
        .filter((id): id is string => Boolean(id));
      const customValueIndex = await fetchCustomValueIndex(supabase, contactIds);

      // Pre-resolve conversations
      const convMap = await resolveConversationsForContacts(
        supabase,
        profile?.account_id,
        user.id,
        contactIds,
      );

      let failedCount = 0;
      const totalRecipients = pendingRecipients.length;

      for (let i = 0; i < pendingRecipients.length; i += SEND_BATCH_SIZE) {
        const rawBatch = pendingRecipients.slice(i, i + SEND_BATCH_SIZE);

        // Atomically claim rows ('pending' | 'failed' -> 'sending') so no other worker/cron can send duplicates.
        const rawIds = rawBatch.map((r) => r.id);
        const { data: claimedRows } = await supabase
          .from('broadcast_recipients')
          .update({ status: 'sending' })
          .in('id', rawIds)
          .in('status', ['pending', 'failed'])
          .select('id');
        const claimedSet = new Set((claimedRows ?? []).map((r) => r.id));
        const batch = rawBatch.filter((r) => claimedSet.has(r.id));

        if (batch.length === 0) continue;

        const apiRecipients = batch
          .filter((r) => r.contact?.phone)
          .map((r) => ({
            phone: r.contact!.phone as string,
            params: r.contact
              ? resolveVariables(
                  (broadcast.template_variables as Record<string, VariableMapping>) ?? {},
                  r.contact,
                  customValueIndex.get(r.contact.id),
                )
              : [],
          }));

        if (apiRecipients.length === 0) continue;

        try {
          const res = await fetch('/api/whatsapp/broadcast', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              recipients: apiRecipients,
              template_name: broadcast.template_name,
              template_language: broadcast.template_language ?? 'en_US',
              is_batch: true,
            }),
          });

          const data = await res.json();
          if (!res.ok) throw new Error(data.error || 'Broadcast API request failed');

          const resultsByPhone = new Map<string, BroadcastApiResult>();
          for (const r of (data.results ?? []) as BroadcastApiResult[]) {
            resultsByPhone.set(r.phone, r);
          }

          const messageInserts: {
            conversation_id: string;
            sender_type: 'agent';
            content_type: 'template';
            content_text: string;
            template_name: string;
            message_id: string;
            status: 'sent';
          }[] = [];
          const convUpdates: { id: string; last_message_text: string; last_message_at: string }[] = [];

          for (const recipient of batch) {
            const phone = recipient.contact?.phone;
            const result = phone ? resultsByPhone.get(phone) : undefined;

            if (!result) {
              failedCount++;
              await supabase
                .from('broadcast_recipients')
                .update({
                  status: 'failed',
                  error_message: 'No phone number on contact',
                })
                .eq('id', recipient.id);
              continue;
            }

            if (result.status === 'sent') {
              await supabase
                .from('broadcast_recipients')
                .update({
                  status: 'sent',
                  sent_at: new Date().toISOString(),
                  whatsapp_message_id: result.whatsapp_message_id ?? null,
                  error_message: null,
                })
                .eq('id', recipient.id);

              const convId = recipient.contact ? convMap.get(recipient.contact.id) : null;
              if (convId && result.whatsapp_message_id) {
                const params = recipient.contact
                  ? resolveVariables(
                      (broadcast.template_variables as Record<string, VariableMapping>) ?? {},
                      recipient.contact,
                      customValueIndex.get(recipient.contact.id),
                    )
                  : [];
                const rendered = renderTemplateBody(templateBody, params);
                messageInserts.push({
                  conversation_id: convId,
                  sender_type: 'agent',
                  content_type: 'template',
                  content_text: rendered,
                  template_name: broadcast.template_name,
                  message_id: result.whatsapp_message_id,
                  status: 'sent',
                });
                convUpdates.push({
                  id: convId,
                  last_message_text: rendered,
                  last_message_at: new Date().toISOString(),
                });
              }
            } else {
              failedCount++;
              await supabase
                .from('broadcast_recipients')
                .update({
                  status: 'failed',
                  error_message: result.error ?? 'Unknown error',
                })
                .eq('id', recipient.id);
            }
          }

          if (messageInserts.length > 0) {
            await supabase.from('messages').insert(messageInserts);
            await Promise.all(
              convUpdates.map((cu) =>
                supabase
                  .from('conversations')
                  .update({
                    last_message_text: cu.last_message_text,
                    last_message_at: cu.last_message_at,
                    updated_at: cu.last_message_at,
                  })
                  .eq('id', cu.id),
              ),
            );
          }
        } catch (err) {
          for (const recipient of batch) {
            failedCount++;
            await supabase
              .from('broadcast_recipients')
              .update({
                status: 'failed',
                error_message: err instanceof Error ? err.message : 'Unknown error',
              })
              .eq('id', recipient.id);
          }
        }

        const progressPct =
          30 + Math.round(((i + batch.length) / totalRecipients) * 60);
        setProgress(progressPct);

        // Keep cron_locked_at fresh so the background cron never steals an active browser send.
        if (Date.now() - lastLockRefresh >= 15_000) {
          lastLockRefresh = Date.now();
          await supabase
            .from('broadcasts')
            .update({ cron_locked_at: new Date().toISOString() })
            .eq('id', broadcastId);
        }

        if (i + SEND_BATCH_SIZE < pendingRecipients.length) {
          await sleep(SEND_BATCH_DELAY_MS);
        }
      }

      setProgress(95);
      const finalStatus = failedCount === totalRecipients ? 'failed' : 'sent';
      await supabase
        .from('broadcasts')
        .update({ status: finalStatus, cron_locked_at: null })
        .eq('id', broadcastId);

      setProgress(100);
    } catch (err) {
      await supabase
        .from('broadcasts')
        .update({ cron_locked_at: null })
        .eq('id', broadcastId);
      throw err;
    } finally {
      setIsProcessing(false);
    }
  }

  return { createAndSendBroadcast, sendScheduledBroadcastNow, isProcessing, progress };
}

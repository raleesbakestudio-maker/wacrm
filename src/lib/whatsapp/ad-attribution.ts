/**
 * Remember which Click-to-WhatsApp ad a contact came from, and carry that ad id
 * on the links the bot sends to our own pages, so the CRM can tie the sale to the ad.
 * Nothing here may ever stop a message: every database step fails quietly.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

const FIELD = 'ad_id'
/** Tracking may never hold a reply back longer than this. */
const WAIT_MS = 1500
/** Meta rejects captions and button-message bodies longer than this. */
const CAPTION_LIMIT = 1024
/** An ad click older than this is no longer credited. */
const KEEP_DAYS = 30
const OUR_LINK = /https?:\/\/(?:class|crm|bakingclass)\.raleesbakestudio\.com\/[^\s*_<>"'`]*(?:_[^\s*_<>"'`]+)*/gi

export interface AdReferral {
  source_type?: string
  source_id?: string
  ctwa_clid?: string
}

/** Pure: add ad_id (and, on page links, the WhatsApp tags) to our own links. */
export function addAdParams(text: string, adId: string): string {
  return text.replace(OUR_LINK, (match) => {
    const url = match.replace(/[.,!?;:)\]]+$/, '')
    const tail = match.slice(url.length)
    const [base, hash] = url.split('#', 2)
    const params = new URLSearchParams(base.split('?')[1] ?? '')
    if (params.has('ad_id')) return match
    const add = [`ad_id=${encodeURIComponent(adId)}`]
    // Short links on crm.* already carry their own source and campaign.
    if (!/^https?:\/\/crm\./i.test(base) && !params.has('utm_source')) {
      add.unshift('utm_source=whatsapp', 'utm_campaign=chatbot')
    }
    const joined = base + (base.includes('?') ? '&' : '?') + add.join('&')
    return joined + (hash !== undefined ? `#${hash}` : '') + tail
  })
}

function withinLimit<T>(work: () => Promise<T>, otherwise: T): Promise<T> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(otherwise), WAIT_MS)
    work()
      .then(resolve)
      .catch((err) => {
        console.error('[ad-attribution] failed:', err)
        resolve(otherwise)
      })
      .finally(() => clearTimeout(timer))
  })
}

export function saveAdReferral(
  db: SupabaseClient,
  accountId: string,
  userId: string,
  contactId: string,
  referral: AdReferral | undefined,
): Promise<void> {
  return withinLimit(() => save(db, accountId, userId, contactId, referral), undefined)
}

/** The text with the contact's ad id on our links, or unchanged if anything goes wrong. */
export function tagAdLinks(
  db: SupabaseClient,
  accountId: string,
  contactId: string,
  text: string,
): Promise<string> {
  return withinLimit(() => tag(db, accountId, contactId, text), text)
}

async function save(
  db: SupabaseClient,
  accountId: string,
  userId: string,
  contactId: string,
  referral: AdReferral | undefined,
): Promise<void> {
  const adId = referral?.source_type === 'ad' ? referral.source_id?.trim() : ''
  if (!adId || !/^\d{6,}$/.test(adId)) return
  try {
    let fieldId = await findFieldId(db, accountId)
    if (!fieldId) {
      const { data, error } = await db
        .from('custom_fields')
        .insert({ account_id: accountId, user_id: userId, field_name: FIELD, field_type: 'text' })
        .select('id')
        .single()
      if (error) throw error
      fieldId = data.id as string
    }
    const { error } = await db.from('contact_custom_values').upsert(
      {
        contact_id: contactId,
        custom_field_id: fieldId,
        value: `${adId}|${new Date().toISOString()}`,
      },
      { onConflict: 'contact_id,custom_field_id' },
    )
    if (error) throw error
  } catch (err) {
    console.error('[ad-attribution] could not save ad id:', err)
  }
}

async function tag(
  db: SupabaseClient,
  accountId: string,
  contactId: string,
  text: string,
): Promise<string> {
  if (!text || !text.match(OUR_LINK)) return text
  try {
    const fieldId = await findFieldId(db, accountId)
    if (!fieldId) return text
    const { data } = await db
      .from('contact_custom_values')
      .select('value')
      .eq('contact_id', contactId)
      .eq('custom_field_id', fieldId)
      .maybeSingle()
    const [adId, seen] = String(data?.value ?? '').split('|')
    if (!/^\d{6,}$/.test(adId)) return text
    if (seen && Date.now() - Date.parse(seen) > KEEP_DAYS * 86_400_000) return text
    const tagged = addAdParams(text, adId)
    // Never let the added parameters push a message over Meta's limit.
    return text.length <= CAPTION_LIMIT && tagged.length > CAPTION_LIMIT ? text : tagged
  } catch (err) {
    console.error('[ad-attribution] could not tag links:', err)
    return text
  }
}

async function findFieldId(db: SupabaseClient, accountId: string): Promise<string | null> {
  const { data } = await db
    .from('custom_fields')
    .select('id')
    .eq('account_id', accountId)
    .eq('field_name', FIELD)
    // Oldest first: if two first clicks ever create the field twice, all use one.
    .order('created_at', { ascending: true })
    .limit(1)
  return (data?.[0]?.id as string | undefined) ?? null
}

import { supabaseAdmin } from '@/lib/flows/admin-client'
import { decrypt } from '@/lib/whatsapp/encryption'
import { sendTemplateMessage } from '@/lib/whatsapp/meta-api'
import {
  isRecipientNotAllowedError,
  isValidE164,
  phoneVariants,
  sanitizePhoneForMeta,
} from '@/lib/whatsapp/phone-utils'
import { isMessageTemplate } from '@/lib/whatsapp/template-row-guard'
import type { MessageTemplate } from '@/types'
import {
  getDefaultWhatsAppConfig,
  jsonWithCors,
  optionsCorsResponse,
  sanitizeMetaParam,
  verifyExternalApiKey,
} from '@/lib/whatsapp/external-auth'

export async function OPTIONS() {
  return optionsCorsResponse()
}

function renderTemplatePreview(
  bodyText: string | undefined | null,
  params: string[],
  templateName: string,
): string {
  if (!bodyText) return `[Template: ${templateName}]`
  return bodyText.replace(/\{\{(\d+)\}\}/g, (_, idxStr) => {
    const idx = Number(idxStr) - 1
    return params[idx] ?? `{{${idxStr}}}`
  })
}

export async function POST(request: Request) {
  if (!verifyExternalApiKey(request)) {
    return jsonWithCors({ error: 'Unauthorized' }, { status: 401 })
  }

  try {
    const body = (await request.json()) as {
      phone?: string
      name?: string
      template_name?: string
      template_language?: string
      params?: unknown[]
      source?: string
      campaign_name?: string
      campaign_id?: string
    }

    const rawPhone = String(body.phone ?? '').trim()
    const templateName = String(body.template_name ?? '').trim()
    const templateLanguage = String(body.template_language ?? 'en_US').trim() || 'en_US'

    if (!rawPhone || !templateName) {
      return jsonWithCors(
        { error: 'phone and template_name are required' },
        { status: 400 },
      )
    }

    const sanitizedPhone = sanitizePhoneForMeta(rawPhone)
    if (!isValidE164(sanitizedPhone)) {
      return jsonWithCors(
        { error: `Invalid phone number format: ${rawPhone}` },
        { status: 400 },
      )
    }

    const config = await getDefaultWhatsAppConfig()
    if (!config) {
      return jsonWithCors(
        { error: 'WhatsApp not configured in wacrm.' },
        { status: 400 },
      )
    }

    const admin = supabaseAdmin()
    const accessToken = decrypt(config.access_token)
    const sanitizedParams = Array.isArray(body.params)
      ? body.params.map((p) => sanitizeMetaParam(p))
      : []

    // Look up template row for rich rendering & component metadata
    const { data: tplRow } = await admin
      .from('message_templates')
      .select('*')
      .eq('account_id', config.account_id)
      .eq('name', templateName)
      .eq('language', templateLanguage)
      .maybeSingle()

    const templateObj: MessageTemplate | undefined = isMessageTemplate(tplRow)
      ? tplRow
      : undefined

    const variants = phoneVariants(sanitizedPhone)
    let waMessageId = ''
    let workingPhone = sanitizedPhone
    let lastError: unknown = null

    for (const variant of variants) {
      try {
        const res = await sendTemplateMessage({
          phoneNumberId: config.phone_number_id,
          accessToken,
          to: variant,
          templateName,
          language: templateLanguage,
          params: sanitizedParams,
          template: templateObj,
        })
        waMessageId = res.messageId
        workingPhone = variant
        lastError = null
        break
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        if (!isRecipientNotAllowedError(msg)) {
          throw err
        }
        lastError = err
      }
    }

    if (lastError) throw lastError

    // Find or create contact + conversation in wacrm so message appears in Inbox
    let conversationId: string | null = null
    try {
      let { data: contact } = await admin
        .from('contacts')
        .select('id, name, phone')
        .eq('account_id', config.account_id)
        .in('phone', variants)
        .limit(1)
        .maybeSingle()

      if (!contact) {
        const { data: createdContact } = await admin
          .from('contacts')
          .insert({
            user_id: config.user_id,
            account_id: config.account_id,
            phone: workingPhone,
            name: body.name?.trim() || workingPhone,
          })
          .select('id, name, phone')
          .single()
        contact = createdContact
      }

      if (contact) {
        let { data: conversation } = await admin
          .from('conversations')
          .select('id')
          .eq('account_id', config.account_id)
          .eq('contact_id', contact.id)
          .limit(1)
          .maybeSingle()

        if (!conversation) {
          const { data: createdConv } = await admin
            .from('conversations')
            .insert({
              user_id: config.user_id,
              account_id: config.account_id,
              contact_id: contact.id,
              status: 'open',
            })
            .select('id')
            .single()
          conversation = createdConv
        }

        if (conversation) {
          conversationId = conversation.id
          const previewText = renderTemplatePreview(
            templateObj?.body_text,
            sanitizedParams,
            templateName,
          )
          await admin.from('messages').insert({
            conversation_id: conversationId,
            sender_type: 'agent',
            content_type: 'template',
            content_text: previewText,
            template_name: templateName,
            message_id: waMessageId,
            status: 'sent',
          })

          await admin
            .from('conversations')
            .update({
              last_message_text: previewText,
              last_message_at: new Date().toISOString(),
              updated_at: new Date().toISOString(),
            })
            .eq('id', conversationId)
        }

        // Group into wacrm Broadcasts list when campaign_id (UUID) is provided
        const rawCampaignId = String(body.campaign_id ?? '').trim()
        const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(rawCampaignId)
        if (isUuid) {
          const campaignName = String(body.campaign_name ?? templateName).trim() || templateName
          await admin
            .from('broadcasts')
            .upsert(
              {
                id: rawCampaignId,
                user_id: config.user_id,
                account_id: config.account_id,
                name: campaignName,
                template_name: templateName,
                template_language: templateLanguage,
                status: 'completed',
                total_recipients: 0,
                audience_filter: {
                  source: body.source || 'external_api',
                  external_campaign_id: rawCampaignId,
                },
              },
              { onConflict: 'id', ignoreDuplicates: true },
            )

          await admin.from('broadcast_recipients').insert({
            broadcast_id: rawCampaignId,
            contact_id: contact.id,
            status: 'sent',
            sent_at: new Date().toISOString(),
            whatsapp_message_id: waMessageId,
          })

          const { count } = await admin
            .from('broadcast_recipients')
            .select('id', { count: 'exact', head: true })
            .eq('broadcast_id', rawCampaignId)

          if (typeof count === 'number') {
            await admin
              .from('broadcasts')
              .update({
                total_recipients: count,
                updated_at: new Date().toISOString(),
              })
              .eq('id', rawCampaignId)
          }
        }
      }
    } catch (dbErr) {
      console.warn('[external/send] Inbox logging warning:', dbErr)
    }

    return jsonWithCors({
      success: true,
      messageId: waMessageId,
      phone: workingPhone,
      conversationId,
    })
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Meta API send failed'
    return jsonWithCors({ error: message }, { status: 502 })
  }
}

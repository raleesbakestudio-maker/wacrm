import { NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/flows/admin-client'
import { decrypt } from '@/lib/whatsapp/encryption'
import { submitMessageTemplate } from '@/lib/whatsapp/meta-api'
import {
  validateTemplatePayload,
  type TemplatePayload,
} from '@/lib/whatsapp/template-validators'
import { buildMetaTemplatePayload } from '@/lib/whatsapp/template-components'
import { normalizeStatus } from '@/lib/whatsapp/template-status-normalize'
import {
  getDefaultWhatsAppConfig,
  jsonWithCors,
  optionsCorsResponse,
  verifyExternalApiKey,
} from '@/lib/whatsapp/external-auth'

const META_API_BASE = 'https://graph.facebook.com/v21.0'

export async function OPTIONS() {
  return optionsCorsResponse()
}

export async function GET(request: Request) {
  if (!verifyExternalApiKey(request)) {
    return jsonWithCors({ error: 'Unauthorized' }, { status: 401 })
  }

  try {
    const config = await getDefaultWhatsAppConfig()
    if (!config) {
      return jsonWithCors(
        { error: 'WhatsApp not configured in wacrm.' },
        { status: 400 },
      )
    }

    const admin = supabaseAdmin()
    const url = new URL(request.url)
    const shouldSync = url.searchParams.get('sync') === '1'

    if (shouldSync && config.waba_id) {
      const accessToken = decrypt(config.access_token)
      const metaRes = await fetch(
        `${META_API_BASE}/${config.waba_id}/message_templates?limit=100&fields=id,name,language,status,category,components,quality_score`,
        { headers: { Authorization: `Bearer ${accessToken}` } },
      )
      if (metaRes.ok) {
        const metaJson = (await metaRes.json()) as {
          data?: Array<{
            id: string
            name: string
            language: string
            status: string
            category: string
            components?: Array<{
              type: string
              text?: string
              format?: string
              buttons?: unknown[]
            }>
          }>
        }
        const rows = metaJson.data ?? []
        for (const t of rows) {
          const body = (t.components ?? []).find((c) => c.type === 'BODY')
          const header = (t.components ?? []).find((c) => c.type === 'HEADER')
          const footer = (t.components ?? []).find((c) => c.type === 'FOOTER')
          const headerFormat = header?.format?.toUpperCase()
          const headerType =
            headerFormat === 'TEXT' ||
            headerFormat === 'IMAGE' ||
            headerFormat === 'VIDEO' ||
            headerFormat === 'DOCUMENT'
              ? headerFormat.toLowerCase()
              : null

          await admin.from('message_templates').upsert(
            {
              user_id: config.user_id,
              account_id: config.account_id,
              name: t.name,
              language: t.language,
              status: normalizeStatus(t.status),
              category: t.category,
              meta_template_id: t.id,
              header_type: headerType,
              header_content: headerType === 'text' ? header?.text ?? null : null,
              body_text: body?.text ?? '',
              footer_text: footer?.text ?? null,
              updated_at: new Date().toISOString(),
            },
            { onConflict: 'user_id,name,language' },
          )
        }
      }
    }

    const { data: templates, error } = await admin
      .from('message_templates')
      .select(
        'id, name, language, status, category, body_text, header_type, header_content, footer_text, sample_values, rejection_reason, updated_at',
      )
      .eq('account_id', config.account_id)
      .order('name', { ascending: true })

    if (error) {
      return jsonWithCors({ error: error.message }, { status: 500 })
    }

    return jsonWithCors({ templates: templates ?? [] })
  } catch (err) {
    return jsonWithCors(
      { error: err instanceof Error ? err.message : 'Failed to list templates' },
      { status: 500 },
    )
  }
}

export async function POST(request: Request) {
  if (!verifyExternalApiKey(request)) {
    return jsonWithCors({ error: 'Unauthorized' }, { status: 401 })
  }

  try {
    const config = await getDefaultWhatsAppConfig()
    if (!config || !config.waba_id) {
      return jsonWithCors(
        { error: 'WhatsApp WABA not configured in wacrm.' },
        { status: 400 },
      )
    }

    const payload = (await request.json()) as TemplatePayload
    try {
      validateTemplatePayload(payload)
    } catch (e) {
      return jsonWithCors(
        { error: e instanceof Error ? e.message : 'Validation failed.' },
        { status: 400 },
      )
    }

    const metaPayload = buildMetaTemplatePayload(payload)
    const accessToken = decrypt(config.access_token)

    const meta = await submitMessageTemplate({
      wabaId: config.waba_id,
      accessToken,
      payload: metaPayload,
    })

    const admin = supabaseAdmin()
    const { data: row, error: upsertErr } = await admin
      .from('message_templates')
      .upsert(
        {
          user_id: config.user_id,
          account_id: config.account_id,
          name: payload.name,
          category: payload.category,
          language: payload.language,
          header_type: payload.header_type ?? null,
          header_content: payload.header_content ?? null,
          header_media_url: payload.header_media_url ?? null,
          header_handle: payload.header_handle ?? null,
          body_text: payload.body_text,
          footer_text: payload.footer_text ?? null,
          buttons: payload.buttons ?? null,
          sample_values: payload.sample_values ?? null,
          status: normalizeStatus(meta.status),
          meta_template_id: meta.id,
          submission_error: null,
          rejection_reason: null,
          last_submitted_at: new Date().toISOString(),
        },
        { onConflict: 'user_id,name,language' },
      )
      .select()
      .single()

    if (upsertErr) {
      return jsonWithCors({ error: upsertErr.message }, { status: 500 })
    }

    return jsonWithCors({ success: true, template: row })
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Meta submit failed.'
    return jsonWithCors({ error: message }, { status: 502 })
  }
}

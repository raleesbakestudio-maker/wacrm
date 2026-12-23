import { decrypt } from '@/lib/whatsapp/encryption'
import { sendAuthenticationTemplate } from '@/lib/whatsapp/meta-api'
import { isValidE164, sanitizePhoneForMeta } from '@/lib/whatsapp/phone-utils'
import {
  getDefaultWhatsAppConfig,
  jsonWithCors,
  verifyExternalApiKey,
} from '@/lib/whatsapp/external-auth'

/**
 * Sends a login OTP for another app (the LMS). Deliberately not logged to the
 * inbox or console: anyone who can read the code can sign in as that person.
 */
export async function POST(request: Request) {
  if (!verifyExternalApiKey(request)) {
    return jsonWithCors({ error: 'Unauthorized' }, { status: 401 })
  }

  try {
    const body = (await request.json()) as { phone?: unknown; code?: unknown }
    const phone = sanitizePhoneForMeta(String(body.phone ?? ''))
    const code = String(body.code ?? '')
    if (!isValidE164(phone) || !/^\d{4,8}$/.test(code)) {
      return jsonWithCors({ error: 'Valid phone and code are required' }, { status: 400 })
    }

    const config = await getDefaultWhatsAppConfig()
    if (!config) {
      return jsonWithCors({ error: 'WhatsApp not configured in wacrm.' }, { status: 400 })
    }

    const templateName = process.env.OTP_TEMPLATE_NAME || 'rbs_login_code'
    const primaryLang = process.env.OTP_TEMPLATE_LANGUAGE || 'en'
    const langsToTry = primaryLang === 'en_US' ? ['en_US', 'en'] : [primaryLang, 'en_US']

    let lastErr: unknown = null
    for (const language of langsToTry) {
      try {
        await sendAuthenticationTemplate({
          phoneNumberId: config.phone_number_id,
          accessToken: decrypt(config.access_token),
          to: phone,
          templateName,
          language,
          code,
        })
        return jsonWithCors({ success: true })
      } catch (e) {
        lastErr = e
        const msg = e instanceof Error ? e.message : String(e)
        if (!msg.includes('132001')) break
      }
    }
    throw lastErr instanceof Error ? lastErr : new Error('Meta API send failed')
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Meta API send failed'
    return jsonWithCors({ error: message }, { status: 502 })
  }
}

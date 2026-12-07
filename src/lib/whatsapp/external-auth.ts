import crypto from 'node:crypto'
import { NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/flows/admin-client'

export const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, x-api-key',
}

export function optionsCorsResponse() {
  return new NextResponse(null, { status: 204, headers: CORS_HEADERS })
}

export function jsonWithCors(
  data: unknown,
  init?: { status?: number },
): NextResponse {
  return NextResponse.json(data, {
    status: init?.status ?? 200,
    headers: CORS_HEADERS,
  })
}

function timingSafeMatch(a: string, b: string): boolean {
  const bufA = Buffer.from(a)
  const bufB = Buffer.from(b)
  if (bufA.length !== bufB.length) return false
  return crypto.timingSafeEqual(bufA, bufB)
}

export function verifyExternalApiKey(request: Request): boolean {
  const candidates = [
    process.env.EXTERNAL_API_KEY,
    process.env.AUTOMATION_CRON_SECRET,
    process.env.CRON_SECRET,
  ]
    .map((v) => v?.trim())
    .filter((v): v is string => Boolean(v))

  if (candidates.length === 0) return false

  const authHeader = request.headers.get('authorization') ?? ''
  const bearer = authHeader.startsWith('Bearer ')
    ? authHeader.slice(7).trim()
    : ''
  const xApiKey = (request.headers.get('x-api-key') ?? '').trim()
  const provided = bearer || xApiKey

  if (!provided) return false
  return candidates.some((expected) => timingSafeMatch(provided, expected))
}

export async function getDefaultWhatsAppConfig() {
  const admin = supabaseAdmin()
  const { data, error } = await admin
    .from('whatsapp_config')
    .select('*')
    .not('phone_number_id', 'is', null)
    .not('access_token', 'is', null)
    .order('created_at', { ascending: true })
    .limit(1)
    .maybeSingle()

  if (error || !data) return null
  return data
}

/**
 * Meta rejects template parameters containing newlines, tabs, or 4+ consecutive spaces.
 */
export function sanitizeMetaParam(value: unknown): string {
  const cleaned = String(value ?? '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/ {4,}/g, ' ')
    .trim()
  return cleaned || '-'
}

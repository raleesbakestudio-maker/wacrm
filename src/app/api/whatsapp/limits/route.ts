import { NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { supabaseAdmin } from '@/lib/automations/admin-client';
import { decrypt } from '@/lib/whatsapp/encryption';
import { verifyPhoneNumber } from '@/lib/whatsapp/meta-api';

function tierToLimit(tier?: string | null): number | null {
  switch ((tier ?? '').toUpperCase()) {
    case 'TIER_250':
      return 250;
    case 'TIER_1K':
    case 'TIER_1000':
      return 1000;
    case 'TIER_2K':
    case 'TIER_2000':
      return 2000;
    case 'TIER_10K':
    case 'TIER_10000':
      return 10000;
    case 'TIER_100K':
    case 'TIER_100000':
      return 100000;
    case 'TIER_UNLIMITED':
    case 'UNLIMITED':
      return null;
    default:
      return null;
  }
}

export async function GET() {
  try {
    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const admin = supabaseAdmin();
    const { data: profile } = await admin
      .from('profiles')
      .select('account_id')
      .eq('user_id', user.id)
      .maybeSingle();

    if (!profile?.account_id) {
      return NextResponse.json({ error: 'Account not found' }, { status: 404 });
    }

    const accountId = profile.account_id;
    const since24h = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();

    const [configRes, messagesRes] = await Promise.all([
      admin
        .from('whatsapp_config')
        .select('phone_number_id, access_token, status')
        .eq('account_id', accountId)
        .maybeSingle(),
      admin
        .from('messages')
        .select('status, conversations!inner(account_id, contact_id)')
        .eq('conversations.account_id', accountId)
        .in('sender_type', ['agent', 'bot'])
        .gte('created_at', since24h)
        .limit(10000),
    ]);

    const cfg = configRes.data;
    let connected = false;
    let phoneNumber: string | null = null;
    let verifiedName: string | null = null;
    let qualityRating: string | null = null;
    let tier: string | null = null;
    let metaError: string | null = null;

    if (cfg?.phone_number_id && cfg?.access_token) {
      try {
        const accessToken = decrypt(cfg.access_token);
        const info = await verifyPhoneNumber({
          phoneNumberId: cfg.phone_number_id,
          accessToken,
        });
        connected = true;
        phoneNumber = info.display_phone_number ?? null;
        verifiedName = info.verified_name ?? null;
        qualityRating = info.quality_rating ?? null;
        tier =
          info.whatsapp_business_manager_messaging_limit ??
          info.messaging_limit_tier ??
          null;
      } catch (err) {
        metaError = err instanceof Error ? err.message : 'Failed to fetch Meta limits';
      }
    }

    const rows = (messagesRes.data ?? []) as Array<{
      status?: string | null;
      conversations?: { contact_id?: string } | Array<{ contact_id?: string }> | null;
    }>;

    const uniqueContacts = new Set<string>();
    let totalSent24h = 0;
    let delivered24h = 0;
    let read24h = 0;
    let failed24h = 0;

    for (const row of rows) {
      totalSent24h += 1;
      const st = (row.status ?? '').toLowerCase();
      if (st === 'failed') {
        failed24h += 1;
      } else {
        if (st === 'delivered' || st === 'read') delivered24h += 1;
        if (st === 'read') read24h += 1;
        const conv = Array.isArray(row.conversations)
          ? row.conversations[0]
          : row.conversations;
        if (conv?.contact_id) uniqueContacts.add(conv.contact_id);
      }
    }

    const dailyLimit = tier ? tierToLimit(tier) : null;
    const uniqueContacts24h = uniqueContacts.size;

    return NextResponse.json({
      connected,
      phoneNumber,
      verifiedName,
      qualityRating,
      tier,
      dailyLimit,
      uniqueContacts24h,
      totalSent24h,
      delivered24h,
      read24h,
      failed24h,
      metaError,
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Failed to load Meta limits' },
      { status: 500 },
    );
  }
}

'use client';

import { useCallback, useEffect, useState } from 'react';
import { Gauge, RefreshCw, ShieldCheck, Send, CheckCheck, Eye, AlertTriangle } from 'lucide-react';
import { cn } from '@/lib/utils';

interface LimitsResponse {
  connected: boolean;
  phoneNumber: string | null;
  verifiedName: string | null;
  qualityRating: string | null;
  tier: string | null;
  dailyLimit: number | null;
  uniqueContacts24h: number;
  totalSent24h: number;
  delivered24h: number;
  read24h: number;
  failed24h: number;
  metaError?: string | null;
}

function qualityBadge(rating: string | null) {
  const r = (rating ?? '').toUpperCase();
  if (r === 'GREEN') {
    return { label: 'HIGH (GREEN)', cls: 'border-emerald-500/40 bg-emerald-500/10 text-emerald-400' };
  }
  if (r === 'YELLOW') {
    return { label: 'MEDIUM (YELLOW)', cls: 'border-amber-500/40 bg-amber-500/10 text-amber-300' };
  }
  if (r === 'RED') {
    return { label: 'LOW (RED)', cls: 'border-red-500/40 bg-red-500/10 text-red-400' };
  }
  return { label: rating || 'UNKNOWN', cls: 'border-slate-700 bg-slate-800 text-slate-300' };
}

function formatTierLabel(tier: string | null, dailyLimit: number | null): string {
  const t = (tier ?? '').toUpperCase();
  if (t === 'TIER_UNLIMITED' || t === 'UNLIMITED') return 'Unlimited / 24h';
  if (dailyLimit !== null) return `${dailyLimit.toLocaleString()} / 24h`;
  return '—';
}

export function MetaLimitsCard() {
  const [data, setData] = useState<LimitsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  const loadLimits = useCallback(async (isRefresh = false) => {
    if (isRefresh) setRefreshing(true);
    else setLoading(true);
    try {
      const res = await fetch('/api/whatsapp/limits', {
        cache: isRefresh ? 'no-store' : 'default',
      });
      if (!res.ok) return;
      const json = (await res.json()) as LimitsResponse;
      setData(json);
    } catch {
      // Non-fatal
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void loadLimits(false);
  }, [loadLimits]);

  const quality = qualityBadge(data?.qualityRating ?? null);
  const dailyLimit = data?.dailyLimit ?? null;
  const used = data?.uniqueContacts24h ?? 0;
  const pct =
    dailyLimit && dailyLimit > 0
      ? Math.min(100, Math.round((used / dailyLimit) * 100))
      : 0;
  const remaining = dailyLimit !== null ? Math.max(0, dailyLimit - used) : null;

  return (
    <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-primary/15 text-primary">
            <Gauge className="h-4 w-4" />
          </div>
          <div>
            <h3 className="text-sm font-semibold text-white">
              Meta Daily Messaging Limit &amp; 24h Usage
            </h3>
            <p className="text-xs text-slate-400">
              {data?.connected
                ? `${data.verifiedName || 'WhatsApp Business'} (${data.phoneNumber || ''})`
                : 'Live Meta Cloud API tier & CRM outbound activity (last 24 hours)'}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          {data?.qualityRating && (
            <span
              className={cn(
                'inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-semibold',
                quality.cls,
              )}
            >
              <ShieldCheck className="h-3 w-3" />
              {quality.label}
            </span>
          )}
          <button
            type="button"
            onClick={() => void loadLimits(true)}
            disabled={refreshing}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-xs text-slate-200 hover:bg-slate-700 disabled:opacity-50"
            title="Refresh Meta limit and 24h usage"
          >
            <RefreshCw className={cn('h-3.5 w-3.5', refreshing && 'animate-spin')} />
            Refresh
          </button>
        </div>
      </div>

      {loading && !data ? (
        <div className="mt-4 h-16 animate-pulse rounded-lg bg-slate-800/60" />
      ) : (
        <div className="mt-4 space-y-4">
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="text-slate-300">
                Daily Tier Limit:{' '}
                <span className="font-semibold text-white">
                  {formatTierLabel(data?.tier ?? null, dailyLimit)}
                </span>
              </span>
              <span className="tabular-nums text-slate-300">
                <span className="font-semibold text-primary">
                  {used.toLocaleString()}
                </span>{' '}
                {dailyLimit !== null ? (
                  <>
                    / {dailyLimit.toLocaleString()} contacts used (
                    <span className="text-emerald-400 font-medium">
                      {remaining?.toLocaleString()} left
                    </span>
                    )
                  </>
                ) : (
                  'contacts messaged (24h)'
                )}
              </span>
            </div>
            {dailyLimit !== null && (
              <div className="h-2 w-full overflow-hidden rounded-full bg-slate-800">
                <div
                  className={cn(
                    'h-full rounded-full transition-all duration-300',
                    pct >= 90 ? 'bg-red-500' : pct >= 70 ? 'bg-amber-400' : 'bg-primary',
                  )}
                  style={{ width: `${pct}%` }}
                />
              </div>
            )}
          </div>

          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
            <div className="rounded-lg border border-slate-800 bg-slate-950/50 px-3 py-2">
              <div className="flex items-center gap-1.5 text-[11px] text-slate-400">
                <Send className="h-3 w-3 text-sky-400" />
                Sent (24h)
              </div>
              <p className="mt-0.5 text-base font-bold text-white tabular-nums">
                {(data?.totalSent24h ?? 0).toLocaleString()}
              </p>
            </div>
            <div className="rounded-lg border border-slate-800 bg-slate-950/50 px-3 py-2">
              <div className="flex items-center gap-1.5 text-[11px] text-slate-400">
                <CheckCheck className="h-3 w-3 text-emerald-400" />
                Delivered (24h)
              </div>
              <p className="mt-0.5 text-base font-bold text-white tabular-nums">
                {(data?.delivered24h ?? 0).toLocaleString()}
              </p>
            </div>
            <div className="rounded-lg border border-slate-800 bg-slate-950/50 px-3 py-2">
              <div className="flex items-center gap-1.5 text-[11px] text-slate-400">
                <Eye className="h-3 w-3 text-primary" />
                Read (24h)
              </div>
              <p className="mt-0.5 text-base font-bold text-white tabular-nums">
                {(data?.read24h ?? 0).toLocaleString()}
              </p>
            </div>
            <div className="rounded-lg border border-slate-800 bg-slate-950/50 px-3 py-2">
              <div className="flex items-center gap-1.5 text-[11px] text-slate-400">
                <AlertTriangle className="h-3 w-3 text-red-400" />
                Failed (24h)
              </div>
              <p className="mt-0.5 text-base font-bold text-white tabular-nums">
                {(data?.failed24h ?? 0).toLocaleString()}
              </p>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

'use client';

import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Bot, ExternalLink, Info, Loader2, MessageCircle, Save, Sparkles } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { GEMINI_MODELS } from '@/lib/ai/gemini';

interface AiSettingsState {
  enabled: boolean;
  has_api_key: boolean;
  api_key_masked: string | null;
  model: string;
  system_prompt: string;
  max_output_tokens: number;
  auto_pause_on_agent_reply: boolean;
}

export function AiSettingsTab() {
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [state, setState] = useState<AiSettingsState>({
    enabled: false,
    has_api_key: false,
    api_key_masked: null,
    model: 'gemini-3.8-flash',
    system_prompt: '',
    max_output_tokens: 200,
    auto_pause_on_agent_reply: true,
  });

  useEffect(() => {
    let cancelled = false;
    fetch('/api/settings/ai', { cache: 'no-store' })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { settings?: AiSettingsState } | null) => {
        if (!cancelled && data?.settings) {
          setState(data.settings);
        }
      })
      .catch(() => toast.error('Failed to load AI settings'))
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  async function handleToggleEnabled() {
    const next = !state.enabled;
    setState((prev) => ({ ...prev, enabled: next }));
    try {
      const res = await fetch('/api/settings/ai', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: next }),
      });
      if (!res.ok) {
        setState((prev) => ({ ...prev, enabled: !next }));
        const data = await res.json().catch(() => ({}));
        toast.error(data.error || 'Failed to toggle Auto-Reply');
        return;
      }
      toast.success(next ? 'AI Auto-Reply enabled' : 'AI Auto-Reply disabled');
    } catch {
      setState((prev) => ({ ...prev, enabled: !next }));
      toast.error('Could not reach the server');
    }
  }

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    try {
      const payload: Record<string, unknown> = {
        enabled: state.enabled,
        model: state.model,
        system_prompt: state.system_prompt,
        max_output_tokens: state.max_output_tokens,
        auto_pause_on_agent_reply: state.auto_pause_on_agent_reply,
      };
      if (apiKeyInput.trim()) {
        payload.gemini_api_key = apiKeyInput.trim();
      }

      const res = await fetch('/api/settings/ai', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data.error || 'Failed to save AI settings');
        return;
      }
      if (data.settings) {
        setState(data.settings);
      }
      setApiKeyInput('');
      toast.success('AI settings saved');
    } catch {
      toast.error('Could not reach the server');
    } finally {
      setSaving(false);
    }
  }

  if (loading) {
    return (
      <div className="flex items-center justify-center py-12 text-slate-400">
        <Loader2 className="size-5 animate-spin mr-2" />
        Loading AI settings...
      </div>
    );
  }

  return (
    <Card className="bg-slate-900 border-slate-700">
      <CardHeader>
        <div className="flex items-center justify-between gap-4">
          <div>
            <CardTitle className="text-white flex items-center gap-2">
              <Bot className="size-5 text-primary" />
              Low-Token Gemini AI Agent
            </CardTitle>
            <CardDescription className="text-slate-400 mt-1">
              Replies automatically only when Flows &amp; Quick Replies do not match. Uses only the last 5 messages to minimize token usage.
            </CardDescription>
          </div>
          <Button
            type="button"
            variant={state.enabled ? 'default' : 'outline'}
            size="sm"
            onClick={() => void handleToggleEnabled()}
            className={
              state.enabled
                ? 'bg-emerald-600 hover:bg-emerald-500 text-white shrink-0'
                : 'border-slate-700 text-slate-300 hover:bg-slate-800 shrink-0'
            }
          >
            <Sparkles className="size-3.5 mr-1.5" />
            {state.enabled ? 'Auto-Reply: ON' : 'Auto-Reply: OFF'}
          </Button>
        </div>
      </CardHeader>

      <CardContent>
        <form onSubmit={handleSave} className="space-y-5">
          <div className="space-y-2">
            <Label htmlFor="gemini_key" className="text-slate-200">
              Gemini API Key
            </Label>
            <Input
              id="gemini_key"
              type="password"
              value={apiKeyInput}
              onChange={(e) => setApiKeyInput(e.target.value)}
              placeholder={
                state.has_api_key
                  ? `Saved (${state.api_key_masked}) — paste new key to replace`
                  : 'AIzaSy...'
              }
              className="bg-slate-950 border-slate-700 text-white"
            />
            <p className="text-xs text-slate-500">
              Encrypted with AES-256-GCM. You can reuse your existing Google AI Studio Gemini key.
            </p>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-2">
              <Label htmlFor="gemini_model" className="text-slate-200">
                Model
              </Label>
              <select
                id="gemini_model"
                value={state.model}
                onChange={(e) => setState((prev) => ({ ...prev, model: e.target.value }))}
                className="w-full h-9 rounded-md border border-slate-700 bg-slate-950 px-3 text-sm text-white"
              >
                {GEMINI_MODELS.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-2">
              <Label htmlFor="max_tokens" className="text-slate-200">
                Max Reply Tokens (80 – 500)
              </Label>
              <Input
                id="max_tokens"
                type="number"
                min={80}
                max={500}
                value={state.max_output_tokens}
                onChange={(e) =>
                  setState((prev) => ({
                    ...prev,
                    max_output_tokens: Number(e.target.value) || 200,
                  }))
                }
                className="bg-slate-950 border-slate-700 text-white"
              />
            </div>
          </div>

          <div className="space-y-2">
            <Label htmlFor="system_prompt" className="text-slate-200">
              Business Knowledge / FAQ (Keep it short to save tokens)
            </Label>
            <Textarea
              id="system_prompt"
              rows={6}
              value={state.system_prompt}
              onChange={(e) =>
                setState((prev) => ({ ...prev, system_prompt: e.target.value }))
              }
              placeholder={
                '- Brand: RaleesBake Studio\n- Starter Class: ₹49 (4-day online baking class)\n- Payment link: https://crm.raleesbakestudio.com/49bot\n- Support contact: +91 8111943760'
              }
              className="bg-slate-950 border-slate-700 text-white text-sm"
            />
          </div>

          <label className="flex items-center gap-2.5 text-sm text-slate-300 cursor-pointer">
            <input
              type="checkbox"
              checked={state.auto_pause_on_agent_reply}
              onChange={(e) =>
                setState((prev) => ({
                  ...prev,
                  auto_pause_on_agent_reply: e.target.checked,
                }))
              }
              className="accent-emerald-500 h-4 w-4"
            />
            <span>
              Auto-pause AI for 24 hours whenever a staff member replies manually
            </span>
          </label>

          <Button
            type="submit"
            disabled={saving}
            className="bg-primary hover:bg-primary/90 text-primary-foreground"
          >
            {saving ? (
              <Loader2 className="size-4 mr-2 animate-spin" />
            ) : (
              <Save className="size-4 mr-2" />
            )}
            Save AI Settings
          </Button>
        </form>

        {/* Setup Guide, Token-Saving Notes & Support Links */}
        <div className="mt-6 rounded-xl border border-slate-800 bg-slate-950/70 p-4 space-y-3">
          <div className="flex items-center gap-2 text-sm font-semibold text-white">
            <Info className="size-4 text-primary shrink-0" />
            <span>Quick Setup Guide &amp; Token-Saving Notes</span>
          </div>
          <ul className="space-y-1.5 text-xs text-slate-400 list-disc pl-4">
            <li>
              <strong className="text-slate-200">Get your Gemini API Key:</strong> Open{' '}
              <a
                href="https://aistudio.google.com/apikey"
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 text-emerald-400 hover:underline font-medium"
              >
                Google AI Studio (aistudio.google.com/apikey)
                <ExternalLink className="size-3" />
              </a>{' '}
              → Sign in with Google → click <em>Create API Key</em> → paste it above.
            </li>
            <li>
              <strong className="text-slate-200">Flows &amp; Quick Replies First (0 Tokens):</strong> AI only replies when your Chatbot Flows and Quick Replies do not match.
            </li>
            <li>
              <strong className="text-slate-200">Smart Cost Control:</strong> Short replies (&ldquo;Ok / Thanks / 👍&rdquo;) are skipped automatically, staff replies pause AI for 24 hours, and only voice notes under 1 MB (~45–60s) are processed.
            </li>
            <li>
              <strong className="text-slate-200">Keep FAQ Short:</strong> Write crisp bullet points in Business Knowledge to keep token usage minimal.
            </li>
          </ul>
          <div className="pt-2 border-t border-slate-800 flex flex-wrap items-center gap-3">
            <a
              href="https://aistudio.google.com/apikey"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800 transition-colors"
            >
              <ExternalLink className="size-3.5 text-primary" />
              Get Gemini API Key
            </a>
            <a
              href="https://wa.me/917025621270?text=Hi%2C%20I%20need%20help%20setting%20up%20the%20AI%20Agent."
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-1.5 text-xs font-medium text-emerald-300 hover:bg-emerald-500/20 transition-colors"
            >
              <MessageCircle className="size-3.5" />
              WhatsApp Support (+91 70256 21270)
            </a>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}

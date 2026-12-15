import { NextResponse } from "next/server";
import { requireRole, toErrorResponse } from "@/lib/auth/account";
import { supabaseAdmin } from "@/lib/automations/admin-client";
import { encrypt, decrypt } from "@/lib/whatsapp/encryption";
import { GEMINI_MODELS, maskSecret } from "@/lib/ai/gemini";

const ALLOWED_MODELS = new Set<string>(GEMINI_MODELS.map((m) => m.id));

export async function GET() {
  try {
    const ctx = await requireRole("admin");

    const admin = supabaseAdmin();
    const { data, error } = await admin
      .from("ai_settings")
      .select(
        "enabled, gemini_api_key, model, system_prompt, max_output_tokens, auto_pause_on_agent_reply, updated_at",
      )
      .eq("account_id", ctx.accountId)
      .maybeSingle();

    if (error) {
      console.error("[GET /api/settings/ai] error:", error);
      return NextResponse.json(
        { error: "Failed to load AI settings" },
        { status: 500 },
      );
    }

    let maskedKey: string | null = null;
    if (data?.gemini_api_key) {
      try {
        maskedKey = maskSecret(decrypt(data.gemini_api_key));
      } catch {
        maskedKey = "••••••••";
      }
    }

    return NextResponse.json({
      settings: {
        enabled: data?.enabled ?? false,
        has_api_key: Boolean(data?.gemini_api_key),
        api_key_masked: maskedKey,
        model: data?.model ?? "gemini-2.5-flash-lite",
        system_prompt: data?.system_prompt ?? "",
        max_output_tokens: data?.max_output_tokens ?? 200,
        auto_pause_on_agent_reply: data?.auto_pause_on_agent_reply ?? true,
        updated_at: data?.updated_at ?? null,
      },
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function PATCH(request: Request) {
  try {
    const ctx = await requireRole("admin");

    const body = (await request.json().catch(() => null)) as {
      enabled?: unknown;
      gemini_api_key?: unknown;
      model?: unknown;
      system_prompt?: unknown;
      max_output_tokens?: unknown;
      auto_pause_on_agent_reply?: unknown;
    } | null;

    if (!body || typeof body !== "object") {
      return NextResponse.json({ error: "Invalid request body" }, { status: 400 });
    }

    const updates: Record<string, unknown> = {
      account_id: ctx.accountId,
      updated_at: new Date().toISOString(),
    };

    if (body.enabled !== undefined) {
      if (typeof body.enabled !== "boolean") {
        return NextResponse.json({ error: "'enabled' must be boolean" }, { status: 400 });
      }
      updates.enabled = body.enabled;
    }

    if (body.gemini_api_key !== undefined && body.gemini_api_key !== null) {
      if (typeof body.gemini_api_key !== "string") {
        return NextResponse.json({ error: "'gemini_api_key' must be string" }, { status: 400 });
      }
      const trimmed = body.gemini_api_key.trim();
      if (trimmed.length > 0) {
        updates.gemini_api_key = encrypt(trimmed);
      } else if (body.gemini_api_key === "") {
        updates.gemini_api_key = null;
      }
    }

    if (body.model !== undefined) {
      if (typeof body.model !== "string" || !ALLOWED_MODELS.has(body.model)) {
        return NextResponse.json({ error: "Unsupported Gemini model" }, { status: 400 });
      }
      updates.model = body.model;
    }

    if (body.system_prompt !== undefined) {
      if (typeof body.system_prompt !== "string") {
        return NextResponse.json({ error: "'system_prompt' must be string" }, { status: 400 });
      }
      updates.system_prompt = body.system_prompt.slice(0, 4000);
    }

    if (body.max_output_tokens !== undefined) {
      const n = Number(body.max_output_tokens);
      if (!Number.isFinite(n) || n < 80 || n > 500) {
        return NextResponse.json(
          { error: "'max_output_tokens' must be between 80 and 500" },
          { status: 400 },
        );
      }
      updates.max_output_tokens = Math.round(n);
    }

    if (body.auto_pause_on_agent_reply !== undefined) {
      if (typeof body.auto_pause_on_agent_reply !== "boolean") {
        return NextResponse.json(
          { error: "'auto_pause_on_agent_reply' must be boolean" },
          { status: 400 },
        );
      }
      updates.auto_pause_on_agent_reply = body.auto_pause_on_agent_reply;
    }

    const admin = supabaseAdmin();
    const { data, error } = await admin
      .from("ai_settings")
      .upsert(updates, { onConflict: "account_id" })
      .select(
        "enabled, gemini_api_key, model, system_prompt, max_output_tokens, auto_pause_on_agent_reply, updated_at",
      )
      .single();

    if (error) {
      console.error("[PATCH /api/settings/ai] error:", error);
      return NextResponse.json(
        { error: "Failed to save AI settings" },
        { status: 500 },
      );
    }

    let maskedKey: string | null = null;
    if (data?.gemini_api_key) {
      try {
        maskedKey = maskSecret(decrypt(data.gemini_api_key));
      } catch {
        maskedKey = "••••••••";
      }
    }

    return NextResponse.json({
      settings: {
        enabled: data.enabled,
        has_api_key: Boolean(data.gemini_api_key),
        api_key_masked: maskedKey,
        model: data.model,
        system_prompt: data.system_prompt,
        max_output_tokens: data.max_output_tokens,
        auto_pause_on_agent_reply: data.auto_pause_on_agent_reply,
        updated_at: data.updated_at,
      },
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}

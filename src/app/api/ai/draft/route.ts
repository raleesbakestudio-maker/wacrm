import { NextResponse } from "next/server";
import { getCurrentAccount, toErrorResponse } from "@/lib/auth/account";
import { supabaseAdmin } from "@/lib/automations/admin-client";
import { decrypt } from "@/lib/whatsapp/encryption";
import { generateGeminiReply, type ChatTurn } from "@/lib/ai/gemini";

export async function POST(request: Request) {
  try {
    const ctx = await getCurrentAccount();

    const body = (await request.json().catch(() => null)) as {
      conversationId?: string;
    } | null;

    const conversationId = body?.conversationId;
    if (!conversationId || typeof conversationId !== "string") {
      return NextResponse.json(
        { error: "conversationId is required" },
        { status: 400 },
      );
    }

    // Verify conversation belongs to caller's account
    const { data: conv } = await ctx.supabase
      .from("conversations")
      .select("id")
      .eq("id", conversationId)
      .eq("account_id", ctx.accountId)
      .maybeSingle();

    if (!conv) {
      return NextResponse.json(
        { error: "Conversation not found" },
        { status: 404 },
      );
    }

    const admin = supabaseAdmin();
    const { data: aiRow } = await admin
      .from("ai_settings")
      .select("gemini_api_key, model, system_prompt, max_output_tokens")
      .eq("account_id", ctx.accountId)
      .maybeSingle();

    if (!aiRow?.gemini_api_key) {
      return NextResponse.json(
        { error: "Add your Gemini API Key in Settings → AI Agent first." },
        { status: 400 },
      );
    }

    const apiKey = decrypt(aiRow.gemini_api_key);

    // Load only the last 5 text messages to keep tokens minimal
    const { data: recentMsgs } = await admin
      .from("messages")
      .select("sender_type, content_text")
      .eq("conversation_id", conversationId)
      .not("content_text", "is", null)
      .order("created_at", { ascending: false })
      .limit(5);

    const history: ChatTurn[] = (recentMsgs ?? [])
      .reverse()
      .filter((m: { content_text: string | null }) => Boolean(m.content_text?.trim()))
      .map((m: { sender_type: string; content_text: string }) => ({
        role: m.sender_type === "customer" ? "user" : "model",
        text: m.content_text,
      }));

    if (history.length === 0) {
      return NextResponse.json(
        { error: "No recent text messages to draft from" },
        { status: 400 },
      );
    }

    let draft: string | null = null;
    try {
      draft = await generateGeminiReply({
        apiKey,
        model: aiRow.model || "gemini-2.5-flash-lite",
        systemPrompt: aiRow.system_prompt || "",
        history,
        maxOutputTokens: aiRow.max_output_tokens ?? 200,
      });
    } catch (aiErr) {
      const msg = aiErr instanceof Error ? aiErr.message : "Gemini request failed";
      console.error("[POST /api/ai/draft] Gemini error:", msg);
      return NextResponse.json({ error: msg }, { status: 502 });
    }

    if (!draft) {
      return NextResponse.json(
        { error: "AI returned an empty reply" },
        { status: 502 },
      );
    }

    return NextResponse.json({ draft });
  } catch (err) {
    return toErrorResponse(err);
  }
}

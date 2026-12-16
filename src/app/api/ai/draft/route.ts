import { NextResponse } from "next/server";
import { getCurrentAccount, toErrorResponse } from "@/lib/auth/account";
import { supabaseAdmin } from "@/lib/automations/admin-client";
import { decrypt } from "@/lib/whatsapp/encryption";
import { downloadMedia, getMediaUrl } from "@/lib/whatsapp/meta-api";
import {
  generateGeminiReply,
  type ChatTurn,
  type InlineMediaInput,
} from "@/lib/ai/gemini";

const MAX_AUDIO_BYTES = 1_000_000;
const MAX_IMAGE_BYTES = 2_000_000;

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
      .select("id, contact_id")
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

    let contactTags: string[] = [];
    if (conv.contact_id) {
      try {
        const { data: ctRows } = await admin
          .from("contact_tags")
          .select("tag:tags(name)")
          .eq("contact_id", conv.contact_id);
        contactTags = (ctRows ?? [])
          .map((r: { tag: { name?: string } | Array<{ name?: string }> | null }) =>
            Array.isArray(r.tag) ? r.tag[0]?.name : r.tag?.name,
          )
          .filter((n: string | undefined): n is string => Boolean(n?.trim()));
      } catch {
        // non-fatal
      }
    }

    // Load only the last 5 messages to keep tokens minimal
    const { data: recentMsgs } = await admin
      .from("messages")
      .select("sender_type, content_type, content_text, media_url")
      .eq("conversation_id", conversationId)
      .order("created_at", { ascending: false })
      .limit(5);

    const chronological = (recentMsgs ?? []).slice().reverse();
    const history: ChatTurn[] = chronological
      .filter((m: { content_text: string | null }) => Boolean(m.content_text?.trim()))
      .map((m: { sender_type: string; content_text: string }) => ({
        role: m.sender_type === "customer" ? "user" : "model",
        text: m.content_text,
      }));

    // If the latest message is a customer voice note or image, attach it for Gemini
    let inlineMedia: InlineMediaInput | undefined;
    const latestMsg = chronological[chronological.length - 1] as
      | { sender_type: string; content_type: string; media_url: string | null }
      | undefined;
    if (
      latestMsg?.sender_type === "customer" &&
      (latestMsg.content_type === "audio" || latestMsg.content_type === "image") &&
      latestMsg.media_url?.startsWith("/api/whatsapp/media/")
    ) {
      const mediaKind: "audio" | "image" =
        latestMsg.content_type === "image" ? "image" : "audio";
      try {
        const mediaId = latestMsg.media_url.replace("/api/whatsapp/media/", "").split("?")[0];
        const { data: waCfg } = await admin
          .from("whatsapp_config")
          .select("access_token")
          .eq("account_id", ctx.accountId)
          .maybeSingle();
        if (mediaId && waCfg?.access_token) {
          const waToken = decrypt(waCfg.access_token);
          const mediaMeta = await getMediaUrl({
            mediaId,
            accessToken: waToken,
          });
          if (mediaMeta?.url) {
            const { buffer, contentType } = await downloadMedia({
              downloadUrl: mediaMeta.url,
              accessToken: waToken,
            });
            const maxBytes =
              mediaKind === "image" ? MAX_IMAGE_BYTES : MAX_AUDIO_BYTES;
            if (buffer.length > 0 && buffer.length <= maxBytes) {
              inlineMedia = {
                kind: mediaKind,
                mimeType:
                  mediaMeta.mimeType ||
                  contentType ||
                  (mediaKind === "image" ? "image/jpeg" : "audio/ogg"),
                base64Data: buffer.toString("base64"),
              };
            }
          }
        }
      } catch (mediaErr) {
        console.warn(`[POST /api/ai/draft] ${mediaKind} fetch failed:`, mediaErr);
      }
    }

    if (history.length === 0 && !inlineMedia) {
      return NextResponse.json(
        { error: "No recent text, voice, or image messages to draft from" },
        { status: 400 },
      );
    }

    let draft: string | null = null;
    try {
      draft = await generateGeminiReply({
        apiKey,
        model: aiRow.model || "gemini-3.8-flash",
        systemPrompt: aiRow.system_prompt || "",
        history,
        maxOutputTokens: aiRow.max_output_tokens ?? 200,
        inlineMedia,
        contactTags,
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

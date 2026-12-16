import { supabaseAdmin } from "@/lib/automations/admin-client";
import { decrypt } from "@/lib/whatsapp/encryption";
import {
  downloadMedia,
  getMediaUrl,
  sendTextMessage,
} from "@/lib/whatsapp/meta-api";
import {
  generateGeminiReply,
  type ChatTurn,
  type InlineAudioInput,
} from "@/lib/ai/gemini";

const MAX_AUDIO_BYTES = 1_000_000; // ~1 MB (~45-60s voice note) to keep token cost low

// Short closing/acknowledgement messages that need zero AI reply (saves tokens)
const ACK_ONLY_REGEX =
  /^(ok|okay|kk|k|oky|thanks|thank you|thx|tq|ty|shari|seri|nandi|fine|good|great|super|nice|done|noted|welcome|👍+|🙏+|👌+|❤️+|😊+|👏+|🎉+)[.!?\s]*$/i;

export interface AiFallbackInput {
  accountId: string;
  phoneNumberId: string;
  accessToken: string;
  toPhone: string;
  conversationId: string;
  aiPausedUntil?: string | null;
  inboundText?: string | null;
  inboundAudioId?: string | null;
  inboundAudioMime?: string | null;
}

/**
 * Low-token AI fallback: only runs when no Flow or Quick Reply matched,
 * AI Auto-Reply is enabled for the account, and a human agent hasn't
 * recently replied in this conversation.
 */
export async function maybeSendAiFallbackReply(
  input: AiFallbackInput,
): Promise<boolean> {
  if (
    !input.inboundAudioId &&
    input.inboundText &&
    ACK_ONLY_REGEX.test(input.inboundText.trim())
  ) {
    return false;
  }

  if (
    input.aiPausedUntil &&
    new Date(input.aiPausedUntil).getTime() > Date.now()
  ) {
    return false;
  }

  const admin = supabaseAdmin();
  const { data: aiRow } = await admin
    .from("ai_settings")
    .select("enabled, gemini_api_key, model, system_prompt, max_output_tokens")
    .eq("account_id", input.accountId)
    .maybeSingle();

  if (!aiRow?.enabled || !aiRow?.gemini_api_key) {
    return false;
  }

  const apiKey = decrypt(aiRow.gemini_api_key);

  const { data: recentMsgs } = await admin
    .from("messages")
    .select("sender_type, content_text")
    .eq("conversation_id", input.conversationId)
    .not("content_text", "is", null)
    .order("created_at", { ascending: false })
    .limit(5);

  const history: ChatTurn[] = (recentMsgs ?? [])
    .reverse()
    .filter((m: { content_text: string | null }) =>
      Boolean(m.content_text?.trim()),
    )
    .map((m: { sender_type: string; content_text: string }) => ({
      role: m.sender_type === "customer" ? "user" : "model",
      text: m.content_text,
    }));

  let inlineAudio: InlineAudioInput | undefined;
  if (input.inboundAudioId) {
    try {
      const mediaMeta = await getMediaUrl({
        mediaId: input.inboundAudioId,
        accessToken: input.accessToken,
      });
      if (mediaMeta?.url) {
        const { buffer, contentType } = await downloadMedia({
          downloadUrl: mediaMeta.url,
          accessToken: input.accessToken,
        });
        if (buffer.length > 0 && buffer.length <= MAX_AUDIO_BYTES) {
          inlineAudio = {
            mimeType:
              input.inboundAudioMime ||
              mediaMeta.mimeType ||
              contentType ||
              "audio/ogg",
            base64Data: buffer.toString("base64"),
          };
        }
      }
    } catch (audioErr) {
      console.warn("[ai-fallback] failed to fetch inbound audio:", audioErr);
    }
  }

  if (history.length === 0 && !inlineAudio) return false;

  const reply = await generateGeminiReply({
    apiKey,
    model: aiRow.model || "gemini-3.8-flash",
    systemPrompt: aiRow.system_prompt || "",
    history,
    maxOutputTokens: aiRow.max_output_tokens ?? 200,
    inlineAudio,
  });

  if (!reply) return false;

  const sent = await sendTextMessage({
    phoneNumberId: input.phoneNumberId,
    accessToken: input.accessToken,
    to: input.toPhone,
    text: reply,
  });

  const nowIso = new Date().toISOString();
  await admin.from("messages").insert({
    conversation_id: input.conversationId,
    sender_type: "bot",
    content_type: "text",
    content_text: reply,
    message_id: sent.messageId,
    status: "sent",
  });

  await admin
    .from("conversations")
    .update({
      last_message_text: reply,
      last_message_at: nowIso,
      updated_at: nowIso,
    })
    .eq("id", input.conversationId);

  return true;
}

import { supabaseAdmin } from "@/lib/automations/admin-client";
import { decrypt } from "@/lib/whatsapp/encryption";
import { sendTextMessage } from "@/lib/whatsapp/meta-api";
import { generateGeminiReply, type ChatTurn } from "@/lib/ai/gemini";

export interface AiFallbackInput {
  accountId: string;
  phoneNumberId: string;
  accessToken: string;
  toPhone: string;
  conversationId: string;
  aiPausedUntil?: string | null;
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

  if (history.length === 0) return false;

  const reply = await generateGeminiReply({
    apiKey,
    model: aiRow.model || "gemini-2.5-flash-lite",
    systemPrompt: aiRow.system_prompt || "",
    history,
    maxOutputTokens: aiRow.max_output_tokens ?? 200,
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

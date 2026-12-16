export interface ChatTurn {
  role: "user" | "model";
  text: string;
}

export interface InlineMediaInput {
  kind: "audio" | "image";
  mimeType: string;
  base64Data: string;
}

export interface GenerateGeminiReplyParams {
  apiKey: string;
  model?: string;
  systemPrompt?: string;
  history: ChatTurn[];
  maxOutputTokens?: number;
  inlineMedia?: InlineMediaInput;
  contactTags?: string[];
}

export const GEMINI_MODELS = [
  { id: "gemini-3.8-flash", label: "Gemini 3.8 Flash (Latest & Recommended)" },
  { id: "gemini-2.5-flash-lite", label: "Gemini 2.5 Flash-Lite (Lightweight)" },
  { id: "gemini-2.5-flash", label: "Gemini 2.5 Flash" },
] as const;

const DEFAULT_SYSTEM_GUARD = [
  "You are a helpful WhatsApp customer support assistant.",
  "Reply concisely (1-3 short sentences) in the same language the customer uses (Malayalam, Manglish, or English).",
  "Use ONLY the business details below. Never invent prices, dates, or links.",
  "If you are unsure or the customer needs human help, politely say a team member will reply shortly.",
].join(" ");

export async function generateGeminiReply({
  apiKey,
  model = "gemini-3.8-flash",
  systemPrompt = "",
  history,
  maxOutputTokens = 200,
  inlineMedia,
  contactTags,
}: GenerateGeminiReplyParams): Promise<string | null> {
  if (!apiKey.trim() || (history.length === 0 && !inlineMedia)) return null;

  const tagContext =
    contactTags && contactTags.length > 0
      ? `\n\nCustomer CRM Tags: ${contactTags.join(", ")}`
      : "";

  const combinedSystem = (
    systemPrompt.trim()
      ? `${DEFAULT_SYSTEM_GUARD}\n\nBusiness Knowledge:\n${systemPrompt.trim()}`
      : DEFAULT_SYSTEM_GUARD
  ) + tagContext;

  // Merge consecutive turns of the same role and ensure the request
  // starts and ends with a `user` turn (Gemini rejects requests ending
  // with a `model` turn, e.g. when drafting a follow-up after a bot reply).
  const normalized: ChatTurn[] = [];
  for (const turn of history) {
    const cleanText = turn.text.slice(0, 800).trim();
    if (!cleanText) continue;
    const prev = normalized[normalized.length - 1];
    if (prev && prev.role === turn.role) {
      prev.text = `${prev.text}\n${cleanText}`;
    } else {
      normalized.push({ role: turn.role, text: cleanText });
    }
  }

  while (normalized.length > 0 && normalized[0].role === "model") {
    normalized.shift();
  }

  if (normalized.length === 0 || normalized[normalized.length - 1].role === "model") {
    normalized.push({
      role: "user",
      text: inlineMedia?.kind === "audio"
        ? "Listen to this customer voice message and reply helpfully."
        : inlineMedia?.kind === "image"
          ? "Look at this customer image and reply helpfully."
          : "Draft a brief, friendly follow-up message for this customer based on the conversation.",
    });
  }

  const contents = normalized.map((turn, idx) => {
    const isLast = idx === normalized.length - 1;
    const parts: Array<
      | { text: string }
      | { inlineData: { mimeType: string; data: string } }
    > = [{ text: turn.text }];

    if (isLast && inlineMedia) {
      parts.push({
        inlineData: {
          mimeType:
            inlineMedia.mimeType.split(";")[0].trim() ||
            (inlineMedia.kind === "image" ? "image/jpeg" : "audio/ogg"),
          data: inlineMedia.base64Data,
        },
      });
    }

    return {
      role: turn.role,
      parts,
    };
  });

  const safeTokens = Math.max(80, Math.min(500, Math.round(maxOutputTokens)));
  // Gemini 2.5/3.x Flash models count internal reasoning/thinking tokens
  // toward maxOutputTokens. Give enough headroom so the visible 1-3 sentence
  // reply is never truncated mid-word.
  const apiMaxTokens = Math.max(700, safeTokens * 3);

  const callModel = async (targetModel: string) =>
    fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(targetModel)}:generateContent?key=${encodeURIComponent(apiKey.trim())}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          systemInstruction: {
            parts: [{ text: combinedSystem }],
          },
          contents,
          generationConfig: {
            temperature: 0.35,
            maxOutputTokens: apiMaxTokens,
          },
        }),
      },
    );

  let res = await callModel(model);
  if (res.status === 404 && model !== "gemini-3.8-flash") {
    res = await callModel("gemini-3.8-flash");
  }

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    let friendly = `Gemini API ${res.status}`;
    try {
      const parsed = JSON.parse(errText) as { error?: { message?: string } };
      if (parsed?.error?.message) friendly = parsed.error.message;
    } catch {
      if (errText) friendly = `${friendly}: ${errText.slice(0, 160)}`;
    }
    throw new Error(friendly);
  }

  const data = (await res.json()) as {
    candidates?: Array<{
      content?: { parts?: Array<{ text?: string; thought?: boolean }> };
    }>;
  };

  const reply = data.candidates?.[0]?.content?.parts
    ?.filter((p) => !p.thought)
    .map((p) => p.text ?? "")
    .join("")
    .trim();

  return reply || null;
}

export function maskSecret(raw: string | null | undefined): string | null {
  if (!raw) return null;
  if (raw.length <= 8) return "••••••••";
  return `${raw.slice(0, 4)}••••${raw.slice(-4)}`;
}

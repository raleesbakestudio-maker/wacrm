export interface ChatTurn {
  role: "user" | "model";
  text: string;
}

export interface GenerateGeminiReplyParams {
  apiKey: string;
  model?: string;
  systemPrompt?: string;
  history: ChatTurn[];
  maxOutputTokens?: number;
}

export const GEMINI_MODELS = [
  { id: "gemini-2.5-flash-lite", label: "Gemini 2.5 Flash-Lite (Lowest Tokens / Fastest)" },
  { id: "gemini-2.0-flash", label: "Gemini 2.0 Flash (Balanced)" },
  { id: "gemini-2.5-flash", label: "Gemini 2.5 Flash (Higher Reasoning)" },
] as const;

const DEFAULT_SYSTEM_GUARD = [
  "You are a helpful WhatsApp customer support assistant.",
  "Reply concisely (1-3 short sentences) in the same language the customer uses (Malayalam, Manglish, or English).",
  "Use ONLY the business details below. Never invent prices, dates, or links.",
  "If you are unsure or the customer needs human help, politely say a team member will reply shortly.",
].join(" ");

export async function generateGeminiReply({
  apiKey,
  model = "gemini-2.5-flash-lite",
  systemPrompt = "",
  history,
  maxOutputTokens = 200,
}: GenerateGeminiReplyParams): Promise<string | null> {
  if (!apiKey.trim() || history.length === 0) return null;

  const combinedSystem = systemPrompt.trim()
    ? `${DEFAULT_SYSTEM_GUARD}\n\nBusiness Knowledge:\n${systemPrompt.trim()}`
    : DEFAULT_SYSTEM_GUARD;

  const contents = history.map((turn) => ({
    role: turn.role,
    parts: [{ text: turn.text.slice(0, 800) }],
  }));

  const safeTokens = Math.max(80, Math.min(500, Math.round(maxOutputTokens)));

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
            maxOutputTokens: safeTokens,
          },
        }),
      },
    );

  let res = await callModel(model);
  if (res.status === 404 && model !== "gemini-2.0-flash") {
    res = await callModel("gemini-2.0-flash");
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
      content?: { parts?: Array<{ text?: string }> };
    }>;
  };

  const reply = data.candidates?.[0]?.content?.parts
    ?.map((p) => p.text ?? "")
    .join("")
    .trim();

  return reply || null;
}

export function maskSecret(raw: string | null | undefined): string | null {
  if (!raw) return null;
  if (raw.length <= 8) return "••••••••";
  return `${raw.slice(0, 4)}••••${raw.slice(-4)}`;
}

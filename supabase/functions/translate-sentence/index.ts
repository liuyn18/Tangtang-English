const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, x-client-info, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function json(status: number, data: Record<string, string>) {
  return Response.json(data, { status, headers: { ...cors, "Cache-Control": "no-store" } });
}

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
  if (request.method !== "POST") return json(405, { error: "method" });

  // Require a real, signed-in Supabase user before spending AI credits.
  const token = request.headers.get("Authorization");
  if (!token || !/^Bearer \S+$/i.test(token)) return json(401, { error: "login" });
  try {
    const auth = await fetch(`${Deno.env.get("SUPABASE_URL")}/auth/v1/user`, {
      headers: {
        Authorization: token,
        apikey: Deno.env.get("SUPABASE_ANON_KEY") ?? "",
      },
      signal: AbortSignal.timeout(5000),
    });
    if (auth.status === 401 || auth.status === 403) return json(401, { error: "login" });
    if (!auth.ok) return json(503, { error: "unavailable" });
    const user = await auth.json();
    if (!user?.id || user.role !== "authenticated" || user.is_anonymous) {
      return json(401, { error: "login" });
    }
  } catch {
    return json(503, { error: "unavailable" });
  }

  const body = await request.json().catch(() => null);
  const text = typeof body?.text === "string" ? body.text.trim() : "";
  if (!text || text.length > 500) return json(400, { error: "question" });

  const endpoint = Deno.env.get("AI_CHAT_COMPLETIONS_URL") || "https://api.siliconflow.cn/v1/chat/completions";
  const model = Deno.env.get("AI_MODEL")?.trim();
  const key = Deno.env.get("AI_API_KEY")?.trim();
  if (!model || !key || !endpoint.startsWith("https://")) {
    return json(503, { error: "unconfigured" });
  }

  try {
    const response = await fetch(endpoint, {
      method: "POST",
      redirect: "error",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      signal: AbortSignal.timeout(25000),
      body: JSON.stringify({
        model,
        temperature: 0.2,
        max_tokens: 500,
        messages: [
          {
            role: "system",
            content: "你是一名小学英语教师。请把用户提供的英文句子准确、自然地翻译成简体中文，适合中国小学三年级学生理解。保留原句含义和语气；不要添加解释、音标、英文原句或引号，只输出中文译文。如果句子存在明显歧义，选择最常见、适合儿童学习的意思。",
          },
          { role: "user", content: text },
        ],
      }),
    });
    if (response.status === 429) return json(429, { error: "rate_limit" });
    if (!response.ok) return json(502, { error: "provider" });
    const result = await response.json();
    const choice = result?.choices?.[0];
    const translation = typeof choice?.message?.content === "string" ? choice.message.content.trim() : "";
    if (!translation || choice.finish_reason === "length" || choice.finish_reason === "content_filter") {
      return json(502, { error: "provider" });
    }
    return json(200, { translation });
  } catch (error) {
    return error instanceof Error && error.name === "TimeoutError"
      ? json(504, { error: "timeout" })
      : json(502, { error: "provider" });
  }
});

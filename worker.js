const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type"
};

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      ...CORS_HEADERS,
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store"
    }
  });
}

async function askGemini(model, message, apiKey) {
  const response = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
      body: JSON.stringify({
        contents: [{ role: "user", parts: [{ text: message }] }],
        generationConfig: { temperature: 0.7, maxOutputTokens: 2048 }
      })
    }
  );
  const raw = await response.text();
  let data;
  try { data = JSON.parse(raw); }
  catch {
    return { ok: false, status: response.status, data: { error: { message: raw.slice(0, 300) || "Invalid Gemini response" } } };
  }
  return { ok: response.ok, status: response.status, data };
}

async function getAvailableModels(apiKey) {
  const response = await fetch("https://generativelanguage.googleapis.com/v1beta/models?pageSize=100", {
    headers: { "x-goog-api-key": apiKey }
  });
  const data = await response.json();
  if (!response.ok) {
    throw new Error(data?.error?.message || "Gemini model discovery failed (HTTP " + response.status + ").");
  }

  const names = (data.models || [])
    .filter(model => (model.supportedGenerationMethods || []).includes("generateContent"))
    .map(model => (model.name || "").replace(/^models\//, ""))
    .filter(name =>
      name &&
      !/embedding|audio|image|tts|transcrib|lyria|robotics|computer-use|deep-research|antigravity/i.test(name)
    );

  const preferred = [
    "gemini-2.5-flash",
    "gemini-flash-latest",
    "gemini-2.5-flash-lite",
    "gemini-flash-lite-latest",
    "gemini-3.5-flash",
    "gemini-3.8-flash",
    "gemini-3.7-flash",
    "gemini-3.6-flash",
    "gemini-3-flash-preview",
    "gemini-3.1-flash-lite",
    "gemini-3.1-flash-lite-preview",
    "gemini-2.5-pro",
    "gemini-pro-latest"
  ];

  const unique = [...new Set(names)];
  const rank = name => {
    const index = preferred.indexOf(name);
    if (index !== -1) return index;
    if (/gemini.*flash/i.test(name)) return 20;
    if (/gemma/i.test(name)) return 30;
    if (/gemini.*pro/i.test(name)) return 40;
    return 50;
  };
  return unique.sort((a, b) => rank(a) - rank(b)).slice(0, 12);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (request.method === "OPTIONS" && url.pathname.startsWith("/api/")) {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    if (url.pathname === "/api/health") {
      return json({
        ok: true,
        service: "ANIMORA AI",
        apiKeyConfigured: Boolean(env.GEMINI_API_KEY)
      });
    }

    if (url.pathname === "/api/models") {
      if (!env.GEMINI_API_KEY) return json({ error: "GEMINI_API_KEY is not configured." }, 500);
      try {
        const response = await fetch("https://generativelanguage.googleapis.com/v1beta/models?pageSize=100", {
          headers: { "x-goog-api-key": env.GEMINI_API_KEY }
        });
        const data = await response.json();
        if (!response.ok) return json({ error: data?.error?.message || "Could not list Gemini models.", upstreamStatus: response.status }, 502);
        const models = (data.models || [])
          .filter(m => (m.supportedGenerationMethods || []).includes("generateContent"))
          .map(m => m.name.replace(/^models\//, ""));
        return json({ ok: true, models });
      } catch (error) {
        return json({ error: error instanceof Error ? error.message : String(error) }, 502);
      }
    }

    if (url.pathname === "/api/chat") {
      if (request.method !== "POST") {
        return json({ error: "Method not allowed. Use POST." }, 405);
      }
      if (!env.GEMINI_API_KEY) {
        return json({ error: "GEMINI_API_KEY is not available to this Worker deployment." }, 500);
      }

      let body;
      try {
        body = await request.json();
      } catch {
        return json({ error: "Request body must be valid JSON." }, 400);
      }

      const message = typeof body?.message === "string" ? body.message.trim() : "";
      if (!message) return json({ error: "Message is required." }, 400);
      if (message.length > 20000) return json({ error: "Message is too long (maximum 20000 characters)." }, 413);

      try {
        const modelCandidates = await getAvailableModels(env.GEMINI_API_KEY);
        if (!modelCandidates.length) {
          return json({ error: "Google API key не має доступних текстових моделей із підтримкою generateContent." }, 503);
        }

        // Try several enabled text models concurrently so one overloaded model
        // does not hold the user request while the remaining models are idle.
        const attempted = await Promise.all(modelCandidates.slice(0, 6).map(async model => {
          const attempt = await askGemini(model, message, env.GEMINI_API_KEY);
          return {
            model,
            status: attempt.status,
            error: attempt.ok ? null : (attempt.data?.error?.message || "Request failed").slice(0, 350),
            result: attempt
          };
        }));

        const successful = attempted.find(item => item.result.ok);
        if (!successful) {
          const attempts = attempted.map(({ model, status, error }) => ({ model, status, error }));
          const firstUsefulError = attempts.find(item => item.error)?.error;
          return json({
            error: firstUsefulError || "All available Gemini models failed.",
            upstreamStatus: attempts[0]?.status || 503,
            attemptedModels: attempts
          }, 503);
        }

        const result = successful.result;
        const usedModel = successful.model;

        const answer = (successfulResult.data?.candidates?.[0]?.content?.parts || [])
          .map(part => part.text || "")
          .join("\n")
          .trim();

        if (!answer) {
          return json({
            error: successfulResult.data?.promptFeedback?.blockReason
              ? "The request was blocked by Gemini: " + successfulResult.data.promptFeedback.blockReason
              : "Gemini returned no text.",
            finishReason: successfulResult.data?.candidates?.[0]?.finishReason || null,
            model: usedModel
          }, 502);
        }

        return json({
          answer,
          model: usedModel,
          fallbackUsed: usedModel !== "gemini-2.5-flash"
        });
      } catch (error) {
        return json({
          error: "Could not reach Gemini API.",
          details: error instanceof Error ? error.message : String(error)
        }, 502);
      }
    }

    if (url.pathname.startsWith("/api/")) {
      return json({ error: "API endpoint not found." }, 404);
    }
    if (env.ASSETS) return env.ASSETS.fetch(request);
    return new Response("ANIMORA assets binding is not configured.", { status: 500 });
  }
};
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
    .map(model => (model.name || "").replace("models/", ""))
    .filter(name => /flash/i.test(name) && !/embedding|audio|image|tts/i.test(name));
  const priority = name => {
    if (name.includes("gemini-2.5-flash") && !name.includes("lite")) return 0;
    if (name.includes("gemini-2.0-flash") && !name.includes("lite")) return 1;
    if (name.includes("gemini-1.5-flash")) return 2;
    if (name.includes("flash-lite")) return 3;
    return 4;
  };
  return [...new Set(names)].sort((a, b) => priority(a) - priority(b)).slice(0, 6);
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
        return json({
          error: "GEMINI_API_KEY is not available to this Worker deployment."
        }, 500);
      }

      let body;
      try {
        body = await request.json();
      } catch {
        return json({ error: "Request body must be valid JSON." }, 400);
      }

      const message = typeof body?.message === "string" ? body.message.trim() : "";
      if (!message) {
        return json({ error: "Message is required." }, 400);
      }
      if (message.length > 20000) {
        return json({ error: "Message is too long (maximum 20000 characters)." }, 413);
      }

      try {
        const modelCandidates = await getAvailableModels(env.GEMINI_API_KEY);
        if (!modelCandidates.length) {
          return json({ error: "У цьому Gemini API-ключі не знайдено доступних Flash-моделей із підтримкою generateContent. Перевір доступ до моделей у Google AI Studio." }, 503);
        }
        const attempts = [];
        let result = null;
        let usedModel = null;

        for (const model of modelCandidates) {
          const attempt = await askGemini(model, message, env.GEMINI_API_KEY);
          attempts.push({ model, status: attempt.status, error: attempt.ok ? null : (attempt.data?.error?.message || "Request failed") });
          if (attempt.ok) {
            result = attempt;
            usedModel = model;
            break;
          }
          result = attempt;
        }

        if (!result?.ok) {
          const detail = result?.data?.error?.message || "Gemini API request failed.";
          return json({
            error: detail,
            upstreamStatus: result?.status || 502,
            attemptedModels: attempts
          }, 503);
        }

        const answer = (result.data?.candidates?.[0]?.content?.parts || [])
          .map(part => part.text || "")
          .join("\n")
          .trim();

        if (!answer) {
          return json({
            error: result.data?.promptFeedback?.blockReason
              ? "The request was blocked by Gemini: " + result.data.promptFeedback.blockReason
              : "Gemini returned no text.",
            finishReason: result.data?.candidates?.[0]?.finishReason || null
          }, 502);
        }

        return json({ answer, model: usedModel, fallbackUsed: usedModel !== "gemini-3.8-flash" });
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

    if (env.ASSETS) {
      return env.ASSETS.fetch(request);
    }

    return new Response("ANIMORA assets binding is not configured.", { status: 500 });
  }
};
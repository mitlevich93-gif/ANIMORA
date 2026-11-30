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
        const upstream = await fetch(
          "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent",
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "x-goog-api-key": env.GEMINI_API_KEY
            },
            body: JSON.stringify({
              contents: [{ role: "user", parts: [{ text: message }] }],
              generationConfig: {
                temperature: 0.7,
                maxOutputTokens: 2048
              }
            })
          }
        );

        const raw = await upstream.text();
        let data;
        try {
          data = JSON.parse(raw);
        } catch {
          return json({ error: "Gemini returned an invalid response.", details: raw.slice(0, 300) }, 502);
        }

        if (!upstream.ok) {
          const detail = data?.error?.message || "Gemini API request failed.";
          return json({
            error: detail,
            upstreamStatus: upstream.status
          }, upstream.status >= 400 && upstream.status < 500 ? 502 : 503);
        }

        const answer = (data?.candidates?.[0]?.content?.parts || [])
          .map(part => part.text || "")
          .join("\n")
          .trim();

        if (!answer) {
          return json({
            error: data?.promptFeedback?.blockReason
              ? "The request was blocked by Gemini: " + data.promptFeedback.blockReason
              : "Gemini returned no text.",
            finishReason: data?.candidates?.[0]?.finishReason || null
          }, 502);
        }

        return json({ answer, model: "gemini-2.5-flash" });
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

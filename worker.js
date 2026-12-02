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
        generationConfig: { temperature: 0.7, maxOutputTokens: 8192 }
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

    if (url.pathname === "/api/video-proxy") {
      if (request.method !== "GET") return json({ error: "Method not allowed. Use GET." }, 405);
      const source = url.searchParams.get("url") || "";
      let target;
      try { target = new URL(source); } catch { return json({ error: "Invalid video URL." }, 400); }
      if (target.protocol !== "https:" || target.hostname !== "zerogpu-aoti-wan2-2-fp8da-aoti-faster.hf.space" || !target.pathname.startsWith("/gradio_api/file=")) {
        return json({ error: "Video source is not an approved ANIMORA animation file." }, 403);
      }
      try {
        const upstream = await fetch(target.toString(), { headers: { "Accept": "video/mp4,application/octet-stream" } });
        if (!upstream.ok) {
          const detail = (await upstream.text()).slice(0, 500);
          return json({ error: "Hugging Face не дозволив отримати тимчасовий MP4 (HTTP " + upstream.status + "): " + detail }, 502);
        }
        const bytes = await upstream.arrayBuffer();
        if (bytes.byteLength < 12) return json({ error: "Hugging Face повернув порожній або неповний відеофайл." }, 502);
        const signature = new Uint8Array(bytes, 4, 4);
        if (String.fromCharCode(...signature) !== "ftyp") {
          const sample = new TextDecoder().decode(bytes.slice(0, Math.min(300, bytes.byteLength)));
          return json({ error: "Hugging Face повернув не MP4-файл: " + sample.slice(0, 220) }, 502);
        }
        return new Response(bytes, { status: 200, headers: {
          ...CORS_HEADERS,
          "Content-Type": "video/mp4",
          "Content-Length": String(bytes.byteLength),
          "Content-Disposition": 'attachment; filename="animora-video.mp4"',
          "Cache-Control": "private, no-store"
        }});
      } catch (error) {
        return json({ error: "Не вдалося передати MP4 через ANIMORA: " + (error instanceof Error ? error.message : String(error)) }, 502);
      }
    }

    if (url.pathname === "/api/character-image") {
      if (request.method !== "POST") return json({ error: "Method not allowed. Use POST." }, 405);
      if (!env.AI) return json({ error: "Workers AI не підключений до Worker. Перевір AI binding у Cloudflare." }, 503);
      let body;
      try { body = await request.json(); } catch { return json({ error: "Request body must be valid JSON." }, 400); }
      const prompt = typeof body?.prompt === "string" ? body.prompt.trim() : "";
      if (!prompt) return json({ error: "Prompt is required." }, 400);
      if (prompt.length > 2000) return json({ error: "Prompt is too long (maximum 2000 characters)." }, 413);
      try {
        const result = await env.AI.run("@cf/black-forest-labs/flux-1-schnell", { prompt, steps: 4 });
        if (!result?.image) return json({ error: "Workers AI не повернув зображення персонажа." }, 502);
        return json({ ok: true, image: result.image, mimeType: "image/jpeg" });
      } catch (error) {
        return json({ error: "Помилка Cloudflare Workers AI: " + (error instanceof Error ? error.message : String(error)) }, 502);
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

        // Try models one by one. Firing six Gemini requests at once can
        // amplify 429/rate-limit errors and overload the user's API quota.
        const attempted = [];
        let successful = null;
        for (const model of modelCandidates.slice(0, 6)) {
          const result = await askGemini(model, message, env.GEMINI_API_KEY);
          const item = {
            model,
            status: result.status,
            error: result.ok ? null : (result.data?.error?.message || "Request failed").slice(0, 350),
            result
          };
          attempted.push(item);
          if (result.ok) {
            successful = item;
            break;
          }
          // A bad key or malformed request will not be fixed by trying
          // another model. Stop early for those permanent client errors.
          if (result.status === 400 || result.status === 401 || result.status === 403) break;
        }

        if (!successful) {
          const attempts = attempted.map(({ model, status, error }) => ({ model, status, error }));
          const firstUsefulError = attempts.find(item => item.error)?.error;
          return json({
            error: firstUsefulError || "All available Gemini models failed.",
            upstreamStatus: attempts[attempts.length - 1]?.status || 503,
            attemptedModels: attempts
          }, 503);
        }

        const result = successful.result;
        const usedModel = successful.model;

        const answer = (result.data?.candidates?.[0]?.content?.parts || [])
          .map(part => part.text || "")
          .join("\n")
          .trim();

        if (!answer) {
          return json({
            error: result.data?.promptFeedback?.blockReason
              ? "The request was blocked by Gemini: " + result.data.promptFeedback.blockReason
              : "Gemini returned no text.",
            finishReason: result.data?.candidates?.[0]?.finishReason || null,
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

    if (url.pathname === "/api/animate") {
      if (request.method !== "POST") return json({ error: "Method not allowed. Use POST." }, 405);
      try {
        const form = await request.formData();
        let image = form.get("image");
        if (!(image instanceof File)) {
          const imageUrl = String(form.get("imageUrl") || "");
          let parsedImageUrl;
          try { parsedImageUrl = new URL(imageUrl); } catch { return json({ error: "Обери створене зображення персонажа або завантаж файл." }, 400); }
          if (parsedImageUrl.protocol !== "https:" || parsedImageUrl.hostname !== "image.pollinations.ai") {
            return json({ error: "Дозволені лише зображення персонажів, створені в ANIMORA." }, 400);
          }
          const imageResponse = await fetch(parsedImageUrl.toString());
          if (!imageResponse.ok) return json({ error: "Не вдалося отримати зображення персонажа. Спробуй створити його ще раз." }, 502);
          const imageBlob = await imageResponse.blob();
          if (!imageBlob.type.startsWith("image/")) return json({ error: "Сервіс повернув файл, який не є зображенням." }, 502);
          if (imageBlob.size > 8 * 1024 * 1024) return json({ error: "Зображення має бути не більше 8 МБ." }, 413);
          image = new File([imageBlob], "animora-character.png", { type: imageBlob.type || "image/png" });
        }
        if (!image.type.startsWith("image/")) return json({ error: "Файл має бути зображенням." }, 400);
        if (image.size > 8 * 1024 * 1024) return json({ error: "Зображення має бути не більше 8 МБ." }, 413);
        const prompt = String(form.get("prompt") || "").trim();
        if (!prompt) return json({ error: "Опиши рух персонажа." }, 400);
        if (prompt.length > 5000) return json({ error: "Опис руху разом з інструкціями задовгий (максимум 5000 символів)." }, 413);

        const duration = Math.max(2, Math.min(3.5, Number(form.get("duration") || 3.5)));
        const steps = Math.max(1, Math.min(12, Math.round(Number(form.get("steps") || 6))));
        const space = "https://zerogpu-aoti-wan2-2-fp8da-aoti-faster.hf.space";

        const upload = new FormData();
        upload.append("files", image, image.name || "animora-character.png");
        const uploaded = await fetch(space + "/gradio_api/upload", { method: "POST", body: upload });
        if (!uploaded.ok) { const detail = (await uploaded.text()).slice(0, 500); return json({ error: "Hugging Face не прийняв зображення персонажа. Перевір формат PNG/JPG/WEBP і повтори спробу.", upstreamStatus: uploaded.status, upstreamDetail: detail }, 502); }
        const paths = await uploaded.json();
        if (!Array.isArray(paths) || !paths[0]) return json({ error: "Сервер анімації повернув невідомий формат файлу." }, 502);

        const imagePath = paths[0];
        const fileData = {
          path: imagePath,
          url: space + "/gradio_api/file=" + imagePath,
          orig_name: image.name || "animora-character.png",
          size: image.size,
          mime_type: image.type || "image/png",
          meta: { _type: "gradio.FileData" }
        };
        const negativePrompt = "色调艳丽, 过曝, 静态, 细节模糊不清, 字幕, 画作, 静止, 整体发灰, 最差质量, 低质量, JPEG压缩残留, 多余的手指, 畸形的肢体, 手指融合, 杂乱的背景, 背景人很多, 倒着走";
        // The faster official ZeroGPU Space uses the standard large GPU tier
        // and a 9-input Gradio API (no last-frame, scheduler, or interpolation controls).
        const data = [
          fileData, prompt, steps, negativePrompt, duration,
          1, 1, 42, true
        ];
        const submitted = await fetch(space + "/gradio_api/call/generate_video", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ data })
        });
        if (!submitted.ok) { const detail = (await submitted.text()).slice(0, 500); return json({ error: "Wan 2.2 не прийняв завдання. Можлива тимчасова помилка або обмеження Hugging Face ZeroGPU.", upstreamStatus: submitted.status, upstreamDetail: detail }, 502); }
        const job = await submitted.json();
        if (!job.event_id) return json({ error: "Сервер анімації не повернув номер завдання." }, 502);

        const stream = await fetch(space + "/gradio_api/call/generate_video/" + encodeURIComponent(job.event_id), {
          headers: { Accept: "text/event-stream" }
        });
        if (!stream.ok || !stream.body) return json({ error: "Не вдалося відкрити потік результату анімації.", upstreamStatus: stream.status }, 502);
        return new Response(stream.body, {
          status: 200,
          headers: {
            ...CORS_HEADERS,
            "Content-Type": "text/event-stream; charset=utf-8",
            "Cache-Control": "no-cache, no-transform",
            "X-Accel-Buffering": "no"
          }
        });
      } catch (error) {
        return json({ error: "Помилка безкоштовного сервера анімації: " + (error instanceof Error ? error.message : String(error)) }, 502);
      }
    }

    if (url.pathname.startsWith("/api/")) {
      return json({ error: "API endpoint not found." }, 404);
    }
    if (env.ASSETS) return env.ASSETS.fetch(request);
    return new Response("ANIMORA assets binding is not configured.", { status: 500 });
  }
};
// Cloudflare Worker for the Got It app, using Google's Gemini API (free tier available).
// It keeps your Gemini API key private and answers requests from your site.
//
// Settings to add in Cloudflare (Settings > Variables and Secrets):
//   GEMINI_API_KEY   (Secret)  create one free at https://aistudio.google.com/apikey
//   ALLOWED_ORIGIN   (Text)    your site's origin, e.g. https://yourname.github.io  (no trailing slash, no path)
//   MODEL            (Text, optional)  defaults to gemini-2.5-flash. Check AI Studio for the models
//                                      your free quota covers, and change this if needed.

export default {
  async fetch(request, env) {
    const origin = request.headers.get("Origin") || "";
    const cors = {
      "Access-Control-Allow-Origin": env.ALLOWED_ORIGIN,
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
      "Vary": "Origin",
    };
    const json = (obj, status = 200) =>
      new Response(JSON.stringify(obj), {
        status,
        headers: { ...cors, "Content-Type": "application/json" },
      });

    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
    if (request.method !== "POST" || origin !== env.ALLOWED_ORIGIN) return json({ error: "forbidden" }, 403);

    let body;
    try { body = await request.json(); } catch { return json({ error: "bad_request" }, 400); }

    const prompt = String(body.prompt || "");
    if (!prompt || prompt.length > 30000) return json({ error: "bad_prompt" }, 400);

    const parts = [];
    if (body.image) {
      if (String(body.image).length > 3000000) return json({ error: "image_too_large" }, 413);
      parts.push({ inline_data: { mime_type: "image/jpeg", data: body.image } });
    }
    parts.push({ text: prompt });

    const model = env.MODEL || "gemini-3.5-flash-lite";
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;

    const payload = JSON.stringify({
      contents: [{ role: "user", parts }],
      generationConfig: {
        // Keep generous room for longer JSON replies.
        maxOutputTokens: 8192,
        temperature: 0.3,
        // Asks Gemini to reply with valid JSON, which the app expects.
        responseMimeType: "application/json",
      },
    });
    const fetchOpts = {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-goog-api-key": env.GEMINI_API_KEY,
      },
      body: payload,
    };

    let r = await fetch(url, fetchOpts);
    if (r.status === 503 || r.status === 500 || r.status === 504) {
      await new Promise((resolve) => setTimeout(resolve, 300));
      r = await fetch(url, fetchOpts);
    }

    if (r.status === 429) return json({ error: "rate_limited" }, 429);
    if (!r.ok) {
      let detail = "";
      try {
        const errBody = await r.json();
        detail = String((errBody && errBody.error && errBody.error.message) || "").slice(0, 300);
      } catch {}
      return json({ error: "upstream", status: r.status, detail }, 502);
    }

    const data = await r.json();
    const cand = data.candidates && data.candidates[0];
    const text = ((cand && cand.content && cand.content.parts) || [])
      .filter((p) => typeof p.text === "string" && !p.thought)
      .map((p) => p.text)
      .join("");
    if (!text) return json({ error: "empty_or_blocked" }, 502);
    return json({ text });
  },
};

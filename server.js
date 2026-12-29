import express from "express";
import path from "path";
import { fileURLToPath } from "url";
import { GoogleGenAI } from "@google/genai";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
app.disable("x-powered-by");
app.use((req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  next();
});
app.use(express.json({ limit: "6mb" }));

const ALLOWED_IMAGE_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
]);

let cachedAi = null;
let cachedKey = null;

function getAiClient() {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) return null;
  if (!cachedAi || cachedKey !== apiKey) {
    cachedAi = new GoogleGenAI({
      apiKey,
      httpOptions: { headers: { "User-Agent": "aistudio-build" } },
    });
    cachedKey = apiKey;
  }
  return cachedAi;
}

function classifyGeminiError(err) {
  const status = Number(err?.status || err?.statusCode || err?.code);
  const msg = String(err?.message || "").toLowerCase();
  if (
    status === 429 ||
    msg.includes("resource_exhausted") ||
    msg.includes("rate limit") ||
    msg.includes("quota")
  ) {
    return { status: 429, error: "rate_limited" };
  }
  if (
    status === 403 ||
    msg.includes("api_key_invalid") ||
    msg.includes("permission_denied") ||
    msg.includes("api key")
  ) {
    return { status: 502, error: "api_key_invalid" };
  }
  return { status: 502, error: "upstream" };
}

app.post("/api/gemini", async (req, res) => {
  const ai = getAiClient();
  if (!ai) {
    return res.status(503).json({
      error: "missing_api_key",
      message: "GEMINI_API_KEY is not configured on the server.",
    });
  }

  const body = req.body && typeof req.body === "object" ? req.body : {};
  const prompt = typeof body.prompt === "string" ? body.prompt : "";
  if (!prompt || prompt.length > 30000) {
    return res.status(400).json({ error: "bad_prompt" });
  }

  const input = [];
  if (body.image != null && body.image !== "") {
    if (typeof body.image !== "string" || body.image.length > 3000000) {
      return res.status(413).json({ error: "image_too_large" });
    }
    let mimeType = "image/jpeg";
    let base64Data = body.image;
    const dataUrlMatch = body.image.match(/^data:([^;]+);base64,(.+)$/s);
    if (dataUrlMatch) {
      mimeType = dataUrlMatch[1].toLowerCase();
      base64Data = dataUrlMatch[2];
    } else if (
      typeof body.mimeType === "string" &&
      ALLOWED_IMAGE_TYPES.has(body.mimeType.toLowerCase())
    ) {
      mimeType = body.mimeType.toLowerCase();
    }
    if (!ALLOWED_IMAGE_TYPES.has(mimeType)) {
      return res.status(400).json({ error: "image_rejected" });
    }
    input.push({
      type: "image",
      mime_type: mimeType,
      data: base64Data,
    });
  }
  input.push({ type: "text", text: prompt });

  const request = {
    model: "gemini-3.5-flash-lite",
    input,
    response_format: { type: "text", mime_type: "application/json" },
    generation_config: { thinking_level: "minimal" },
    store: false,
  };

  const isTransientOrRate = (err) => {
    const mapped = classifyGeminiError(err);
    const code = Number(err?.status || err?.statusCode);
    return mapped.status === 429 || code === 503;
  };

  try {
    let interaction;
    try {
      interaction = await ai.interactions.create(request);
    } catch (firstErr) {
      if (!isTransientOrRate(firstErr)) throw firstErr;
      await new Promise((r) => setTimeout(r, 400));
      interaction = await ai.interactions.create(request);
    }
    const text = interaction.output_text || "";
    if (!text.trim()) {
      return res.status(502).json({ error: "empty_or_blocked" });
    }
    return res.json({ text });
  } catch (err) {
    console.error("[/api/gemini] error:", err?.message || err);
    const mapped = classifyGeminiError(err);
    return res.status(mapped.status).json({ error: mapped.error });
  }
});

app.get("/api/health", (_req, res) => {
  res.json({ ok: true });
});

app.get(["/", "/index.html"], (_req, res) => {
  res.sendFile(path.join(__dirname, "index.html"));
});

app.use((req, res) => {
  if (req.path.startsWith("/api/")) {
    return res.status(404).json({ error: "not_found" });
  }
  res.sendFile(path.join(__dirname, "index.html"));
});

const PORT = Number(process.env.PORT) || 3000;
app.listen(PORT, "0.0.0.0", () => {
  console.log(`Got It server listening on http://0.0.0.0:${PORT}`);
});

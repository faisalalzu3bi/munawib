// Munawib AI proxy (Supabase Edge Function, Deno).
// The Anthropic API key lives ONLY here, as a Supabase secret (ANTHROPIC_API_KEY).
// It never reaches the browser. Only signed-in users can call it, with an hourly limit.
//
// Deploy:  supabase functions deploy munawib-ai
// Secret:  supabase secrets set ANTHROPIC_API_KEY=sk-ant-...

import Anthropic from "npm:@anthropic-ai/sdk";
import { createClient } from "npm:@supabase/supabase-js@2";

const MODEL = Deno.env.get("MUNAWIB_MODEL") ?? "claude-opus-5-5";
const CALLS_PER_HOUR = Number(Deno.env.get("MUNAWIB_AI_LIMIT") ?? "60");
const MAX_MESSAGES = 24;
const MAX_CHARS = 60_000;

// Set ALLOWED_ORIGIN to your Vercel URL (for example https://munawib.vercel.app) to lock the function to your site.
const CORS = {
  "Access-Control-Allow-Origin": Deno.env.get("ALLOWED_ORIGIN") ?? "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const SYSTEM =
  "You are Munawib, the AI built into a smart push-to-talk radio for industrial control-room operators. " +
  "You summarize shift radio traffic, write handover reports and answer operators using only the shift log you are given. " +
  "Put safety-critical facts first (isolations, open work permits, leaks). Never invent facts and never give operating " +
  "instructions beyond what the log says. When the user asks for JSON, reply with the JSON object only.";

const anthropic = new Anthropic(); // reads ANTHROPIC_API_KEY

function reply(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });
}

type Msg = { role: "user" | "assistant"; content: string };

function cleanMessages(input: unknown): Msg[] | null {
  if (!Array.isArray(input) || input.length === 0 || input.length > MAX_MESSAGES) return null;
  let total = 0;
  const out: Msg[] = [];
  for (const m of input) {
    if (!m || (m.role !== "user" && m.role !== "assistant") || typeof m.content !== "string") return null;
    const content = m.content.trim();
    if (!content) continue;
    total += content.length;
    if (total > MAX_CHARS) return null;
    const last = out[out.length - 1];
    if (last && last.role === m.role) last.content += "\n\n" + content; // merge same-role turns
    else out.push({ role: m.role, content });
  }
  while (out.length && out[0].role !== "user") out.shift();
  while (out.length && out[out.length - 1].role !== "user") out.pop();
  return out.length ? out : null;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return reply({ error: "method_not_allowed" }, 405);

  // 1) who is calling? (the user's own token, so Row Level Security applies)
  const supabase = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, {
    global: { headers: { Authorization: req.headers.get("Authorization") ?? "" } },
  });
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return reply({ error: "unauthorized" }, 401);

  // 2) hourly limit per user
  const since = new Date(Date.now() - 3_600_000).toISOString();
  const { count } = await supabase.from("ai_calls").select("id", { count: "exact", head: true }).gte("at", since);
  if ((count ?? 0) >= CALLS_PER_HOUR) return reply({ error: "rate_limited" }, 429);

  // 3) validate input
  const body = await req.json().catch(() => null);
  const messages = cleanMessages(body?.messages);
  if (!messages) return reply({ error: "bad_request" }, 400);
  const quick = body?.tier === "quick";
  await supabase.from("ai_calls").insert({});

  // 4) ask Claude
  try {
    const response = await anthropic.beta.messages.create({
      model: MODEL,
      max_tokens: quick ? 4000 : 8000,
      system: SYSTEM,
      messages,
      output_config: { effort: quick ? "low" : "medium" },
      // if a request is declined, the API re-runs it on Anthropic's recommended fallback model
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
    });
    if (response.stop_reason === "refusal") return reply({ error: "refused", text: "" }, 200);
    const text = response.content
      .filter((b): b is Extract<typeof b, { type: "text" }> => b.type === "text")
      .map((b) => b.text)
      .join("");
    return reply({ text, model: response.model });
  } catch (e) {
    console.error("anthropic error", e instanceof Error ? e.message : e);
    const status = e instanceof Anthropic.APIError && e.status === 429 ? 429 : 502;
    return reply({ error: status === 429 ? "rate_limited" : "ai_unavailable" }, status);
  }
});

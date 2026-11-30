// Munawib AI proxy (Supabase Edge Function, Deno).
// The Anthropic API key lives ONLY here, as a Supabase secret (ANTHROPIC_API_KEY).
// It never reaches the browser. Only signed-in users can call it, with an hourly limit.
// Open the function URL in a browser (GET) for a health check: key set? model reachable?

import Anthropic from "npm:@anthropic-ai/sdk";
import { createClient } from "npm:@supabase/supabase-js@2";

const MODEL = Deno.env.get("MUNAWIB_MODEL") ?? "claude-opus-5-5";
const CALLS_PER_HOUR = Number(Deno.env.get("MUNAWIB_AI_LIMIT") ?? "60");
const MAX_MESSAGES = 24;
const MAX_CHARS = 60_000;

const CORS = {
  "Access-Control-Allow-Origin": Deno.env.get("ALLOWED_ORIGIN") ?? "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};

const SYSTEM =
  "You are Munawib, the AI built into a smart push-to-talk radio for industrial control-room operators. " +
  "You summarize shift radio traffic, write handover reports and answer operators using only the shift log you are given. " +
  "Put safety-critical facts first (isolations, open work permits, leaks). Never invent facts and never give operating " +
  "instructions beyond what the log says. When the user asks for JSON, reply with the JSON object only, no code fences.";

const KEY = (Deno.env.get("ANTHROPIC_API_KEY") ?? "").trim();
const anthropic = new Anthropic({ apiKey: KEY });

function reply(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });
}

// short, non-secret reason for a failure
function why(e: unknown) {
  if (e instanceof Anthropic.APIError) return `anthropic ${e.status}: ${String(e.message).slice(0, 200)}`;
  return String(e instanceof Error ? e.message : e).slice(0, 200);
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
    if (last && last.role === m.role) last.content += "\n\n" + content;
    else out.push({ role: m.role, content });
  }
  while (out.length && out[0].role !== "user") out.shift();
  while (out.length && out[out.length - 1].role !== "user") out.pop();
  return out.length ? out : null;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });

  // health check: no user data and no tokens spent (looking up a model is free)
  if (req.method === "GET") {
    const h: Record<string, unknown> = {
      ok: false,
      model: MODEL,
      key_set: KEY.startsWith("sk-ant-"),
      supabase_env: Boolean(Deno.env.get("SUPABASE_URL") && Deno.env.get("SUPABASE_ANON_KEY")),
    };
    if (!h.key_set) h.error = "ANTHROPIC_API_KEY secret is missing or wrong (it must start with sk-ant-)";
    else {
      try { await anthropic.models.retrieve(MODEL); h.model_reachable = true; h.ok = h.supabase_env; }
      catch (e) { h.model_reachable = false; h.error = why(e); }
    }
    return reply(h);
  }
  if (req.method !== "POST") return reply({ error: "method_not_allowed" }, 405);

  // 1) who is calling? (the user's own token, so Row Level Security applies)
  const jwt = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!jwt) return reply({ error: "unauthorized", detail: "no token" }, 401);
  const supabase = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, {
    global: { headers: { Authorization: `Bearer ${jwt}` } },
    auth: { persistSession: false },
  });
  const { data: { user }, error: authErr } = await supabase.auth.getUser(jwt);
  if (!user) return reply({ error: "unauthorized", detail: authErr?.message ?? "no user" }, 401);

  // 2) hourly limit per user (RLS limits the count to this user's own rows)
  const since = new Date(Date.now() - 3_600_000).toISOString();
  const { count } = await supabase.from("ai_calls").select("id", { count: "exact", head: true }).gte("at", since);
  if ((count ?? 0) >= CALLS_PER_HOUR) return reply({ error: "rate_limited" }, 429);

  // 3) validate input
  const body = await req.json().catch(() => null);
  const messages = cleanMessages(body?.messages);
  if (!messages) return reply({ error: "bad_request" }, 400);
  const quick = body?.tier === "quick";
  const { error: logErr } = await supabase.from("ai_calls").insert({});
  if (logErr) console.error("ai_calls insert", logErr.message);

  // 4) ask Claude
  try {
    const response = await anthropic.messages.create({
      model: MODEL,
      max_tokens: quick ? 4000 : 8000,
      system: SYSTEM,
      messages,
      output_config: { effort: quick ? "low" : "medium" },
    });
    if (response.stop_reason === "refusal") return reply({ error: "refused", text: "" }, 200);
    const text = response.content
      .filter((b): b is Extract<typeof b, { type: "text" }> => b.type === "text")
      .map((b) => b.text)
      .join("");
    return reply({ text, model: response.model });
  } catch (e) {
    const detail = why(e);
    console.error("anthropic error", detail);
    const status = e instanceof Anthropic.APIError && e.status === 429 ? 429 : 502;
    return reply({ error: status === 429 ? "rate_limited" : "ai_unavailable", detail }, status);
  }
});

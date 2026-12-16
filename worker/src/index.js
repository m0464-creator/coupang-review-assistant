// Independent AI backend for the Coupang review app. Holds the API key; the phone never sees it.
// Endpoints: POST /extract (screenshot -> product/deadline list), POST /draft (experience -> review + quality check),
//            GET /usage. Every call needs the owner's bearer token, a matching Origin, and stays under the monthly cap.
// Request bodies (captures, reviews) are never logged or stored.
import CRA from "../../docs/logic.js";

// $ per 1M tokens (in, out). Cached from Anthropic pricing 2026-11-03; unknown model => most expensive (conservative cap).
const PRICES = { "claude-haiku-5-5": [0.1, 0.5], "claude-sonnet-5-5": [2, 10], "claude-opus-5-5": [4, 20] };
const FALLBACK_PRICE = [8, 40];
const MAX_IMAGE_B64 = 5_500_000, IMAGE_TOKENS_WORST = 4000, MIN_TOKEN_LEN = 16;
const J = (obj, status = 200, extra = {}) => new Response(JSON.stringify(obj), { status, headers: { "content-type": "application/json; charset=utf-8", ...extra } });
const day = () => new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
const bad = (msg) => Object.assign(new Error(msg), { status: 400, msg });
const limit = () => Object.assign(new Error("limit"), { status: 429 });

function safeEqual(a, b) { // constant-time-ish compare
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let r = 0; for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i); return r === 0;
}
const price = (model) => PRICES[model] || FALLBACK_PRICE;
const cost = (model, u) => { const [pi, po] = price(model); return ((u.input_tokens || 0) * pi + (u.output_tokens || 0) * po) / 1e6; };
const worstCost = (model, inputTokens, maxOut) => { const [pi, po] = price(model); return (inputTokens * pi + maxOut * po) / 1e6; };
const budgetStub = (env) => env.BUDGET.get(env.BUDGET.idFromName("main"));

async function guard(req, env, b) {
  const origin = req.headers.get("origin") || "";
  const cors = { "access-control-allow-origin": env.ALLOWED_ORIGIN, "access-control-allow-headers": "authorization,content-type", "vary": "origin" };
  if (req.method === "OPTIONS") return { res: new Response(null, { status: 204, headers: cors }) };
  if (origin !== env.ALLOWED_ORIGIN) return { res: J({ error: "origin" }, 403) };
  if (typeof env.APP_TOKEN !== "string" || env.APP_TOKEN.length < MIN_TOKEN_LEN) return { res: J({ error: "server not configured" }, 503, cors) }; // never accept an unset/short secret
  if (await b.authLocked()) return { res: J({ error: "locked today" }, 429, cors) };
  const tok = (req.headers.get("authorization") || "").replace(/^Bearer /, "");
  if (!safeEqual(tok, env.APP_TOKEN)) { await b.authFail(); return { res: J({ error: "auth" }, 401, cors) }; }
  return { cors };
}

const textOf = (r) => (r.content || []).filter((b) => b.type === "text").map((b) => b.text).join("").trim();
// Every model call: reserve worst-case cost atomically -> call -> settle to the real cost (refund if it fails).
async function metered(ctx, model, system, content, maxTokens, inputTokens) {
  const { env, ai, b } = ctx, cap = Number(env.MONTHLY_CAP_USD || 3), dayCap = Number(env.DAILY_CALL_CAP || 150);
  const reserved = worstCost(model, inputTokens, maxTokens);
  const r = await b.reserve({ amount: reserved, cap, dayCap });
  if (!r.ok) throw limit();
  let res;
  try {
    res = await ai.messages.create({ model, max_tokens: maxTokens, system, messages: [{ role: "user", content }], ...(env.EFFORT ? { output_config: { effort: env.EFFORT } } : {}) });
  } catch (e) { await b.settle({ reserved, actual: 0 }); throw e; }
  const actual = cost(model, res.usage || {});
  await b.settle({ reserved, actual: Math.max(actual, 0) });
  ctx.spent += actual;
  return res;
}

async function extract(body, ctx) {
  const { env } = ctx;
  if (!/^image\/(jpeg|png|webp)$/.test(body.mediaType || "") || typeof body.data !== "string" || body.data.length > MAX_IMAGE_B64) throw bad("bad image");
  const model = env.MODEL_EXTRACT || "claude-haiku-5-5";
  const system = "쿠팡 '리뷰관리 > 작성 가능한 후기' 화면 캡처에서 미작성 상품 목록을 읽는다. 화면에 보이는 것만 쓴다. " +
    "각 상품마다 {\"product\": 상품명(옵션이 보이면 뒤에 붙임), \"due\": 작성 마감일 YYYY-MM-DD 또는 null} 인 JSON 배열만 출력한다. " +
    "마감일이 'D-5', '5일 남음', '12.30까지' 같은 형태면 오늘 날짜(" + day() + ")를 기준으로 날짜로 바꾼다. 마감 표시가 없으면 null. 설명이나 코드블록 없이 JSON 배열만.";
  const r = await metered(ctx, model, system, [{ type: "image", source: { type: "base64", media_type: body.mediaType, data: body.data } }, { type: "text", text: "미작성 상품 목록을 JSON 배열로." }], 4000, IMAGE_TOKENS_WORST);
  const m = textOf(r).match(/\[[\s\S]*\]/);
  let items = []; try { items = JSON.parse(m ? m[0] : "[]"); } catch { items = []; }
  items = (Array.isArray(items) ? items : []).filter((i) => i && typeof i.product === "string" && i.product.trim()).slice(0, 100)
    .map((i) => ({ product: i.product.trim().slice(0, 150), due: /^\d{4}-\d{2}-\d{2}$/.test(i.due || "") ? i.due : null }));
  return { items };
}

const STYLE = "당신은 쿠팡 구매후기를 대신 정리해 주는 도우미다. 반드시 지킬 것:\n" +
  "1) 사용자가 입력한 경험(아래 '내 경험')에 있는 사실만 쓴다. 없는 기능·수치·기간·비교·가격·사용 상황을 절대 지어내지 않는다. 입력에 없는 숫자는 쓰지 않는다.\n" +
  "2) 말투: 해요체, 담백하고 사람이 직접 쓴 느낌. 과장·광고 문구(최고, 무조건, 강추, 인생템 등) 금지. 장점만 나열하지 말고 입력된 아쉬운 점도 반영한다.\n" +
  "3) 링크·URL·이모지 남발·소제목·Q&A 형식 금지. 스펙 나열보다 실사용 장면 중심.\n" +
  "4) 분량: 일반 후기는 3~8문장, 체험단 후기는 공백 포함 250~600자. 분량이 부족해도 장면·느낌·행동을 새로 만들지 말고, 입력된 사실을 풀어서 쓰거나 입력에 있는 아쉬운 점과 맞는 사람을 덧붙여 채운다. 입력이 적으면 짧게 끝낸다.\n" +
  "5) 의료·건강 효능 주장 금지. 대가성 문구는 내가 따로 붙이니 '제공받아' 같은 표현도 본문에 쓰지 않는다.\n" +
  "6) 후기 본문만 출력한다(머리말, 설명, 따옴표 없음).";

async function draft(body, ctx) {
  const { env } = ctx, it = body.item || {};
  const item = { id: it.id, product: String(it.product || "").slice(0, 150), kind: it.kind === "trial" ? "trial" : "normal", use: String(it.use || "").slice(0, 500), good: String(it.good || "").slice(0, 1000), bad: String(it.bad || "").slice(0, 1000), who: String(it.who || "").slice(0, 300), memo: String(it.memo || "").slice(0, 1000), photos: it.photos || "" };
  if (!(item.memo + item.good + item.use).trim()) throw bad("실제 사용 경험을 먼저 입력해 주세요.");
  const hist = (body.history || []).filter((d) => typeof d === "string").slice(-200).map((d, i) => ({ id: "h" + i, draft: d }));
  const avoid = hist.slice(-5).map((h) => (h.draft.split(/[.!?\n]/)[0] || "").slice(0, 40)).filter(Boolean);
  const facts = "상품: " + item.product + "\n구분: " + (item.kind === "trial" ? "체험단(제품을 제공받음)" : "일반 구매후기") + "\n내 경험:\n- 사용 상황: " + item.use + "\n- 좋았던 점: " + item.good.replace(/\n/g, " / ") +
    "\n- 아쉬운 점: " + item.bad.replace(/\n/g, " / ") + "\n- 어떤 분께 맞는지: " + item.who + "\n- 메모: " + item.memo + (avoid.length ? "\n\n최근 후기 시작 문장과 겹치지 않게 쓰기: " + avoid.join(" | ") : "");
  const model = env.MODEL_DRAFT || "claude-sonnet-5-5";
  let text = "", content = facts, check, tries = 0;
  for (; tries < 2; tries++) {
    const r = await metered(ctx, model, STYLE, content, 2000, Math.ceil((STYLE.length + content.length) / 1.5));
    text = textOf(r).replace(/^["“]|["”]$/g, "");
    check = CRA.check(item, text, hist);
    const fixable = check.errors.filter((e) => !e.includes("사진"));   // photo ticking is the user's job, not rewriting
    if (!fixable.length) break;
    content = facts + "\n\n이전 초안의 문제: " + fixable.join(" ") + "\n위 문제를 고쳐 처음부터 다시 쓰기.";
  }
  return { text, errors: check.errors, warnings: check.warnings, retried: tries > 0 };
}

export async function handle(req, env, deps) {
  const b = deps.budget || budgetStub(env);
  const g = await guard(req, env, b); if (g.res) return g.res;
  const url = new URL(req.url), cap = Number(env.MONTHLY_CAP_USD || 3);
  if (req.method === "GET" && url.pathname === "/usage") { const u = await b.usage(); return J({ monthUSD: +u.spent.toFixed(4), capUSD: cap, callsToday: u.calls }, 200, g.cors); }
  if (req.method !== "POST" || !["/extract", "/draft"].includes(url.pathname)) return J({ error: "not found" }, 404, g.cors);
  let reqId = "";
  try {
    const body = await req.json();
    reqId = typeof body.requestId === "string" ? body.requestId.slice(0, 64) : "";
    if (!reqId) throw bad("requestId required");
    if (!(await b.begin(reqId))) return J({ error: "duplicate", msg: "같은 요청이 이미 처리됐어요." }, 409, g.cors);
    const ctx = { env, ai: deps.anthropic, b, spent: 0 };
    let out; try { out = await (url.pathname === "/extract" ? extract : draft)(body, ctx); } catch (e) { await b.end(reqId, false); throw e; }
    await b.end(reqId, true);
    const u = await b.usage();
    return J({ ...out, costUSD: +ctx.spent.toFixed(5), monthUSD: +u.spent.toFixed(4), capUSD: cap }, 200, g.cors);
  } catch (e) {
    if (e.status === 400) return J({ error: "bad request", msg: e.msg || e.message }, 400, g.cors);
    if (e.status === 429 && e.message === "limit") return J({ error: "limit", msg: "이번 달(또는 오늘) 사용 한도에 도달했어요." }, 429, g.cors);
    return J({ error: "upstream", msg: "AI 호출에 실패했어요. 잠시 후 다시 시도하세요." }, 502, g.cors);   // details are not echoed or logged
  }
}

export default {
  async fetch(req, env) {
    const { default: Anthropic } = await import("@anthropic-ai/sdk");
    return handle(req, env, { anthropic: new Anthropic({ apiKey: env.ANTHROPIC_API_KEY, baseURL: env.ANTHROPIC_BASE_URL || undefined }) });
  },
};

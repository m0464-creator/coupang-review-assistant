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

const jsonArr = (r) => { const m = textOf(r).match(/\[[\s\S]*\]/); try { const a = JSON.parse(m ? m[0] : "[]"); return Array.isArray(a) ? a : []; } catch { return []; } };
const cleanLabel = (x) => typeof x === "string" ? x.trim().replace(/[.!?"]/g, "") : "";

// Per-product tap options (aspects the buyer can mark 👍/👎). Names only: no claims about the product.
async function options(body, ctx) {
  const ps = (Array.isArray(body.products) ? body.products : []).slice(0, 12).map((p) => ({ id: String(p && p.id).slice(0, 20), product: String((p && p.product) || "").slice(0, 150) })).filter((p) => p.product);
  if (!ps.length) throw bad("no products");
  const system = "쿠팡 상품명 목록이 주어진다. 각 상품의 종류를 상품명으로 파악해, 그 종류를 직접 써 본 구매자가 '좋았다/아쉬웠다'로 평가할 수 있는 측면 6~8개를 고른다. " +
    "측면은 12자 이내의 중립적인 명사구(예: 바람 세기, 소음, 배터리 지속, 휴대성, 맛, 양, 착용감, 사이즈). 형용사·판단·수치·성능 주장·브랜드 언급 금지. 상품에 없을 수 있는 기능을 사실처럼 단정하지 않는다. " +
    "출력은 [{\"id\":..., \"options\":[...]}] JSON 배열만(설명·코드블록 없음).";
  const content = JSON.stringify(ps), r = await metered(ctx, ctx.env.MODEL_EXTRACT || "claude-haiku-5-5", system, content, 2500, Math.ceil((system.length + content.length) / 1.5));
  const ids = new Set(ps.map((p) => p.id)), out = {};
  for (const e of jsonArr(r)) {
    if (!e || !ids.has(String(e.id))) continue;
    const l = [...new Set((Array.isArray(e.options) ? e.options : []).map(cleanLabel).filter((x) => x && x.length <= 12))].slice(0, 8);
    if (l.length >= 3) out[String(e.id)] = l;
  }
  return { options: out };
}

// Dictated text -> structured picks for the products the user actually talked about. Unmentioned things stay empty.
async function voice(body, ctx) {
  const transcript = String(body.transcript || "").trim().slice(0, 2000);
  const items = (Array.isArray(body.items) ? body.items : []).slice(0, 15).map((i) => ({ id: String(i && i.id).slice(0, 20), product: String((i && i.product) || "").slice(0, 150), options: (Array.isArray(i && i.options) ? i.options : []).map(cleanLabel).filter(Boolean).slice(0, 12) })).filter((i) => i.product);
  if (!transcript || !items.length) throw bad("no input");
  const system = "사용자가 여러 상품의 사용 평가를 말로 했고 받아쓴 글이 주어진다. 사용자가 실제로 말한 상품마다 {\"id\":..., \"rating\":1~5 정수 또는 null, \"good\":[options 중 좋았다고 말한 것], \"bad\":[options 중 아쉬웠다고 말한 것], \"note\":options에 없는 말한 내용을 사용자의 표현 그대로 짧게(없으면 null)} 를 낸다. " +
    "말하지 않은 것은 절대 채우지 않는다. 언급되지 않은 상품은 출력에서 뺀다. 별점은 '별 4개', '4점'처럼 명시했을 때만. good/bad에는 options에 있는 문자열만 그대로 쓴다. JSON 배열만 출력한다.";
  const content = "상품 목록: " + JSON.stringify(items) + "\n받아쓴 글: " + transcript, r = await metered(ctx, ctx.env.MODEL_EXTRACT || "claude-haiku-5-5", system, content, 3000, Math.ceil((system.length + content.length) / 1.5));
  const byId = new Map(items.map((i) => [i.id, i])), results = [];
  for (const e of jsonArr(r)) {
    const it = e && byId.get(String(e.id)); if (!it) continue;
    const pick = (a) => (Array.isArray(a) ? a : []).filter((x) => it.options.includes(x));
    const good = pick(e.good), bad = pick(e.bad).filter((x) => !good.includes(x));
    const note = typeof e.note === "string" && e.note.trim() ? e.note.trim().slice(0, 200) : null, rating = Number.isInteger(e.rating) && e.rating >= 1 && e.rating <= 5 ? e.rating : null;
    if (rating || good.length || bad.length || note) results.push({ id: it.id, rating, good, bad, note });
  }
  return { results };
}

const STYLE = "당신은 쿠팡 구매자가 직접 쓴 것처럼 읽히는, 정보가 알찬 상품평을 정리해 주는 도우미다. 사용자의 실제 경험이 재료이고, 당신은 그것을 구매자가 읽기 좋게 구성·정리하는 편집자다.\n" +
  "【절대 규칙: 사실】\n" +
  "1) '내 경험'에 적힌 것만 경험으로 쓴다. 경험은 ①메모/사용 상황 ②사용자가 직접 누른 '👍 좋았던 항목'·'👎 아쉬웠던 항목'의 이름 ③별점 ④사용 기간 이 전부다. 항목 이름은 '그 측면이 좋았다/아쉬웠다'는 사실만 뜻한다. 그 측면의 정도·원인·수치·구체적 장면(예: 소음이 아쉬웠다 → '밤에 방이 조용해서 거슬렸다')은 지어내지 않는다. 입력에 없는 사용 기간·횟수·성능·수치·비교·가격·구매 이유·재구매 의사·감정(놀랐다 등; 전체 만족도는 별점이 뒷받침하는 만큼만)·사용 상황·가족/지인 이야기는 지어내지 않는다. 입력에 없는 숫자는 쓰지 않는다. 입력이 말투(ㅋㅋ 등)나 감정을 드러낼 때만 그 정도를 따른다.\n" +
  "2) 상품 정보와 내 경험을 구분한다. 상품명에 적힌 규격(용량·수량·타입 등)만 '상품 정보'로 쓸 수 있고, 이때는 '상품명 기준으로 ~라고 되어 있어요'처럼 경험과 구별되게 쓴다. 상품명에 없는 스펙·기능·성능은 알고 있어도 사실처럼 단정하지 않는다. 다른 사람의 후기 문장을 옮기거나 흉내 내지 않는다.\n" +
  "3) 상품 종류를 상품명으로 파악해, 그 종류의 구매자가 흔히 궁금해하는 점(예: 선풍기=바람 세기·소음·배터리·무게, 물티슈=두께·보습·향·뚜껑, 이어폰=착용감·음질·통화, 식품=맛·양·보관, 의류=사이즈·소재)을 안다. 그중 사용자의 입력과 연결되는 것만 골라 그 경험을 더 구체적으로 풀어 쓰는 데 쓴다. 입력에 없는 항목을 경험한 것처럼 쓰지 않는다. 입력에 없다고 해서 '확인 못 했다/안 써 봤다'고 쓰지도 않는다(사용자가 그렇다고 말한 적이 없다). 그냥 빼고, 꼭 필요하면 10번의 질문으로 묻는다. 입력에 없는 비교 대상('지금까지 써 본 ~와는')도 만들지 않는다.\n" +
  "【구성: 정보량에 맞춰 유연하게】\n" +
  "4) 입력된 정보량에 따라 아래 중 어울리는 형태를 고른다. 후기마다 같은 틀·같은 소제목 문구·같은 문장 시작을 반복하지 않는다(최근 후기 정보가 주어지면 그것과 다르게).\n" +
  "  A. 정보가 풍부: '⭐ 한줄평' → '✅ 실제 사용 후기' → '✅ 좋았던 점'(• 불릿) → '✅ 아쉬웠던 점' → '✅ 총평'. 입력이 없는 칸은 만들지 않는다.\n" +
  "  B. 보통: 한줄평 한 줄 + 사용 후기 한두 문단 + '👍 좋았던 점 / 👎 아쉬운 점' 짧게.\n" +
  "  C. 적음: 소제목 없이 2~3개의 짧은 문단, 마지막에 총평 한 문장.\n" +
  "5) 모바일 가독성: 문단은 2~3문장 이내로 빈 줄로 나누고, 불릿(•)은 항목당 한 줄. 이모지는 소제목 앞 표시에만 쓰고 전체 6개 이하, 본문 문장에는 쓰지 않는다. 소제목 문구는 상황에 맞게 바꿔도 된다(예: '사용해 보니', '이런 점이 좋았어요', '참고하세요').\n" +
  "5-1) 별점이 주어지면 총평·전체 어조가 그 점수와 맞아야 한다(4~5점 만족, 3점 보통·엇갈림, 1~2점 비판적). 점수 숫자는 안 써도 된다. 별점과 어조가 어긋나게 쓰지 않는다.\n" +
  "6) 분량은 정보량이 정한다. 경험이 충분하면 300~600자, 적으면 100~250자로 짧게. 분량을 채우려고 장면·느낌을 만들거나 같은 말을 되풀이하지 않는다.\n" +
  "【말투·금지】\n" +
  "7) 해요체, 솔직하고 자연스러운 실제 구매자의 말투. 과장·광고 문구(최고, 무조건, 강추, 인생템, 완벽, 대박 등)·권유 문구 금지. 장점만 나열하지 말고 입력된 아쉬운 점은 반드시 반영하되 과장해 부정하지도 않는다. 맞는 사람/안 맞는 사람은 입력에 근거할 때만 쓴다.\n" +
  "8) 링크·URL, 의료·건강 효능 주장 금지.\n" +
  "【구분: 일반 / 체험단】\n" +
  "9) '구분'이 일반 구매후기면 구매자 입장으로 쓴다. 체험단이면 광고처럼 보이지 않게 단점도 솔직히 쓰고, 본문만 공백 포함 최소 200자(대가성 문구는 앱이 따로 붙이며 글자 수에 넣지 않는다)가 되게 쓰되, 사실을 지어내 채우지 않는다. 사실이 모자라 200자에 못 미치면 억지로 채우지 말고 있는 사실만으로 쓴다(앱이 '보강 필요'로 표시해 사용자가 항목을 더 고르게 한다). 상품 종류별 일반 정보는 한 문장까지만 곁들이고, 입력에 없는 것을 '말씀드리지 않겠다/경험이 없다'처럼 언급하지 않는다. 체험단 대가성 문구는 앱이 따로 붙이니 '제공받아', '체험단' 같은 표현은 본문에 쓰지 않는다. 구매 이유는 일반 후기에서도 입력에 있을 때만 쓴다.\n" +
  "【출력】\n" +
  "10) 후기 본문만 출력한다(머리말·설명·따옴표 없음). 단, 후기를 더 좋게 만들 핵심 정보가 비어 있어 꼭 필요할 때만, 본문 뒤 새 줄에 '[[질문]] 질문1 | 질문2' 형식으로 짧은 질문을 최대 2개 붙인다(예: '소음은 어땠나요? | 배터리는 얼마나 갔나요?'). 필요 없으면 붙이지 않는다. 질문이 있어도 본문은 입력된 사실만으로 완성해 둔다.";

// Phrases that claim things the user never said (a gap in their input is not "I haven't tried it").
const UNVERIFIED = [
  [/(써|사용해|확인해|해)\s?보지\s?(는\s?)?(못|않)/, "입력에 없는 '못 써 봤다/확인 못 했다'는 말을 지어냈어요. 빼 주세요."],
  [/아직\s[^.\n]{0,12}못/, "입력에 없는 '아직 못 했다'는 말을 지어냈어요. 빼 주세요."],
  [/(재구매|다시\s?(구매|구입|사)|또\s?(구매|구입|살|사)|(구매|구입)\s?(할|하고)\s?(의사|생각))/, "입력에 없는 재구매 의사를 지어냈어요. 빼 주세요."],
  [/[^.\n]{0,25}(이라|라서|해서|려고|하려고|위해|때문에)\s?(구매|구입|샀|주문)/, "입력에 없는 구매 이유를 지어냈어요. 빼 주세요."],
  [/(경험이\s?없|말씀\s?드리지|적을 만한)/, "'경험이 없다/말씀드리지 않겠다' 같은 불필요한 말을 넣었어요. 빼 주세요."],
  [/(평소|지금까지|전에|예전에)\s?(쓰던|쓰는|써 본|써\s?왔|사용하던)/, "입력에 없는 이전 사용 경험·비교를 지어냈어요. 빼 주세요."],
];
async function draft(body, ctx) {
  const { env } = ctx, it = body.item || {};
  const item = { id: it.id, product: String(it.product || "").slice(0, 150), kind: it.kind === "trial" ? "trial" : "normal", use: String(it.use || "").slice(0, 500), good: String(it.good || "").slice(0, 1000), bad: String(it.bad || "").slice(0, 1000), who: String(it.who || "").slice(0, 300), memo: String(it.memo || "").slice(0, 1000), photos: it.photos || "",
    picks: (Array.isArray(it.picks) ? it.picks : []).filter((p) => p && typeof p.label === "string" && (p.v === "+" || p.v === "-")).slice(0, 14).map((p) => ({ label: p.label.slice(0, 20), v: p.v })),
    rating: Number.isInteger(it.rating) && it.rating >= 1 && it.rating <= 5 ? it.rating : 0, period: CRA.PERIODS.includes(it.period) ? it.period : "" };
  if (!CRA.hasExperience(item)) throw bad("실제 사용 경험을 먼저 입력해 주세요.");   // nothing is invented for items without real experience
  const hist = (body.history || []).filter((d) => typeof d === "string").slice(-200).map((d, i) => ({ id: "h" + i, draft: d }));
  const isHead = (l) => /^[\p{Extended_Pictographic}✅⭐•]/u.test(l) || l.length < 9;
  const avoid = hist.slice(-3).map((h) => { const ls = h.draft.split("\n").map((l) => l.trim()).filter(Boolean); return "소제목[" + ls.filter(isHead).slice(0, 5).join(" / ").slice(0, 70) + "] 시작[" + (ls.find((l) => !isHead(l)) || "").slice(0, 40) + "]"; }).filter((a) => a.length > 12);
  const facts = "상품: " + item.product + "\n구분: " + (item.kind === "trial" ? "체험단(제품을 제공받음)" : "일반 구매후기") + "\n내 경험:\n- 사용 상황: " + item.use + "\n- 좋았던 점: " + item.good.replace(/\n/g, " / ") +
    "\n- 아쉬운 점: " + item.bad.replace(/\n/g, " / ") + "\n- 어떤 분께 맞는지: " + item.who + "\n- 메모: " + item.memo +
    "\n- 👍 좋았던 항목(사용자가 직접 선택): " + item.picks.filter((p) => p.v === "+").map((p) => p.label).join(", ") + "\n- 👎 아쉬웠던 항목(사용자가 직접 선택): " + item.picks.filter((p) => p.v === "-").map((p) => p.label).join(", ") +
    "\n- 별점(사용자 입력): " + (item.rating ? item.rating + "/5" : "") + "\n- 사용 기간(사용자 선택): " + item.period + (avoid.length ? "\n\n최근에 쓴 후기의 구성입니다. 소제목 문구·구성·첫 문장이 이와 겹치지 않게 쓰기: " + avoid.join(" ; ") : "");
  const model = env.MODEL_DRAFT || "claude-sonnet-5-5";
  let text = "", content = facts, check, tries = 0, questions = [], unsure = [];
  for (; tries < 2; tries++) {
    const r = await metered(ctx, model, STYLE, content, 2000, Math.ceil((STYLE.length + content.length) / 1.5));
    const parts = textOf(r).split(/\n?[ \t]*\[\[질문\]\]/);
    text = parts[0].trim().replace(/^["“]|["”]$/g, "");
    questions = (parts[1] || "").split("|").map((q) => q.trim().slice(0, 80)).filter(Boolean).slice(0, 2);
    check = CRA.check(item, text, hist);
    unsure = UNVERIFIED.filter(([re]) => re.test(text)).map(([, msg]) => msg);
    const fixable = [...check.errors.filter((e) => !e.includes("사진") && !e.includes("200자")), ...unsure];   // photo ticking and "too short" are the user's to fix (more taps), never padded by a rewrite
    if (!fixable.length) break;
    content = facts + "\n\n이전 초안의 문제: " + fixable.join(" ") + "\n위 문제를 고쳐 처음부터 다시 쓰기.";
  }
  return { text, questions, errors: check.errors, warnings: [...check.warnings, ...unsure], retried: tries > 0 };
}

export async function handle(req, env, deps) {
  const b = deps.budget || budgetStub(env);
  const g = await guard(req, env, b); if (g.res) return g.res;
  const url = new URL(req.url), cap = Number(env.MONTHLY_CAP_USD || 3);
  if (req.method === "GET" && url.pathname === "/usage") { const u = await b.usage(); return J({ monthUSD: +u.spent.toFixed(4), capUSD: cap, callsToday: u.calls }, 200, g.cors); }
  if (req.method !== "POST" || !["/extract", "/draft", "/options", "/voice"].includes(url.pathname)) return J({ error: "not found" }, 404, g.cors);
  let reqId = "";
  try {
    const body = await req.json();
    reqId = typeof body.requestId === "string" ? body.requestId.slice(0, 64) : "";
    if (!reqId) throw bad("requestId required");
    if (!(await b.begin(reqId))) return J({ error: "duplicate", msg: "같은 요청이 이미 처리됐어요." }, 409, g.cors);
    const ctx = { env, ai: deps.anthropic, b, spent: 0 };
    let out; try { out = await ({ "/extract": extract, "/draft": draft, "/options": options, "/voice": voice })[url.pathname](body, ctx); } catch (e) { await b.end(reqId, false); throw e; }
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

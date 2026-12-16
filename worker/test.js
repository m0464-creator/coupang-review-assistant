import assert from "assert";
import { handle } from "./src/index.js";
import { BudgetCore } from "./src/budget.js";

const ORIGIN = "https://m0464-creator.github.io", TOKEN = "secret-token-1234567890";
const mkBudget = () => { const m = new Map(); return new BudgetCore({ get: async (k) => m.get(k), put: async (k, v) => void m.set(k, v) }); };
const mkEnv = (o = {}) => ({ ALLOWED_ORIGIN: ORIGIN, APP_TOKEN: TOKEN, MONTHLY_CAP_USD: "3", DAILY_CALL_CAP: "150", ...o });
let n = 0;
const req = (path, body, { token = TOKEN, origin = ORIGIN, method = "POST", id = "r" + ++n } = {}) =>
  new Request("https://api.example/" + path, { method, headers: { authorization: "Bearer " + token, origin, "content-type": "application/json" }, body: method === "POST" ? JSON.stringify({ requestId: id, ...body }) : undefined });
const ai = (texts, usage = { input_tokens: 1000, output_tokens: 500 }, delay = 0) => { const calls = []; let i = 0; return { calls, messages: { create: async (p) => { calls.push(p); if (delay) await new Promise((r) => setTimeout(r, delay)); return { content: [{ type: "text", text: texts[Math.min(i++, texts.length - 1)] }], usage }; } } }; };
const item = { id: 1, product: "텀블러", kind: "normal", use: "출퇴근 때 한 달", good: "뚜껑이 잘 닫혀요", bad: "세척이 번거로워요", who: "", memo: "" };
const GOOD = "한 달 동안 출퇴근길에 들고 다녔는데 뚜껑이 잘 닫혀서 가방에 넣기 편했어요. 다만 세척은 조금 번거로웠어요.";
const run = (r, env, a, budget) => handle(r, env, { anthropic: a, budget });

// --- auth: origin, wrong token, EMPTY token, unconfigured server, lockout
let b = mkBudget(), env = mkEnv();
assert.strictEqual((await run(req("draft", { item }, { origin: "https://evil.example" }), env, ai(["x"]), b)).status, 403);
assert.strictEqual((await run(req("draft", { item }, { token: "wrong" }), env, ai(["x"]), b)).status, 401);
assert.strictEqual((await run(req("draft", { item }, { token: "" }), env, ai(["x"]), b)).status, 401, "empty bearer rejected");
for (const bad of [undefined, "", "short"]) assert.strictEqual((await run(req("draft", { item }, { token: "" }), mkEnv({ APP_TOKEN: bad }), ai(["x"]), mkBudget())).status, 503, "unset/short APP_TOKEN never authenticates (" + bad + ")");
b = mkBudget(); for (let i = 0; i < 20; i++) await run(req("draft", { item }, { token: "bad" + i }), env, ai(["x"]), b);
assert.strictEqual((await run(req("draft", { item }), env, ai(["x"]), b)).status, 429, "locked after 20 failures");

// --- draft ok: Sonnet 2/10 => 1000*2+500*10 = $0.007 charged (reservation replaced by actual)
b = mkBudget(); let a = ai([GOOD]);
let r = await run(req("draft", { item }), env, a, b), j = await r.json();
assert.strictEqual(r.status, 200); assert.deepStrictEqual(j.errors, []); assert.strictEqual(j.costUSD, 0.007); assert.strictEqual(a.calls[0].model, "claude-sonnet-5-5");
assert.ok(a.calls[0].messages[0].content.includes("출퇴근 때 한 달") && a.calls[0].system.includes("지어내지"));
assert.strictEqual(a.calls[0].temperature, undefined);
assert.ok(Math.abs((await b.usage()).spent - 0.007) < 1e-9);
// questions block is split off the body, capped at 2, and never copied into the review text
b = mkBudget(); a = ai([GOOD + "\n[[질문]] 소음은 어땠나요? | 배터리는요? | 세 번째는 버림"]);
j = await (await run(req("draft", { item }), env, a, b)).json();
assert.strictEqual(j.text, GOOD); assert.deepStrictEqual(j.questions, ["소음은 어땠나요?", "배터리는요?"]);
j = await (await run(req("draft", { item }, { id: "noq" }), env, ai([GOOD]), mkBudget())).json(); assert.deepStrictEqual(j.questions, []);
// invented "haven't tried it" / past-use claims trigger one rewrite, and are surfaced as a warning if they persist
a = ai([GOOD + " 소음은 아직 확인해 보지 못했어요.", GOOD]);
j = await (await run(req("draft", { item }, { id: "unv" }), env, a, mkBudget())).json(); assert.strictEqual(a.calls.length, 2); assert.strictEqual(j.retried, true); assert.strictEqual(j.text, GOOD);
j = await (await run(req("draft", { item }, { id: "unv2" }), env, ai([GOOD + " 평소 쓰던 것과 달라요."]), mkBudget())).json(); assert.ok(j.warnings.some((w) => w.includes("지어냈어요")));

// --- no experience => 400, no AI call, no charge; missing requestId => 400
a = ai(["x"]); b = mkBudget();
assert.strictEqual((await run(req("draft", { item: { ...item, use: "", good: "", memo: "" } }), env, a, b)).status, 400); assert.strictEqual(a.calls.length, 0);
assert.strictEqual((await run(new Request("https://api.example/draft", { method: "POST", headers: { authorization: "Bearer " + TOKEN, origin: ORIGIN }, body: JSON.stringify({ item }) }), env, a, b)).status, 400);
assert.strictEqual((await b.usage()).spent, 0);

// --- quality failure => one retry with the problem fed back
b = mkBudget(); a = ai(["여기서 사세요 https://x.com", GOOD]);
j = await (await run(req("draft", { item }), env, a, b)).json();
assert.strictEqual(a.calls.length, 2); assert.strictEqual(j.retried, true); assert.deepStrictEqual(j.errors, []); assert.ok(a.calls[1].messages[0].content.includes("링크"));

// --- CONCURRENCY: 50 simultaneous requests against a tiny cap must never overshoot it
b = mkBudget(); env = mkEnv({ MONTHLY_CAP_USD: "0.1" }); a = ai([GOOD], { input_tokens: 1000, output_tokens: 500 }, 5);
const rs = await Promise.all(Array.from({ length: 50 }, () => run(req("draft", { item }), env, a, b)));
const oks = rs.filter((x) => x.status === 200).length, lim = rs.filter((x) => x.status === 429).length;
assert.ok(oks >= 1 && oks + lim === 50, `ok=${oks} limited=${lim}`);
assert.ok((await b.usage()).spent <= 0.1 + 1e-9, "spent " + (await b.usage()).spent);
assert.strictEqual(a.calls.length, oks, "no model call is made once the cap is reserved away");

// --- daily call cap
b = mkBudget(); env = mkEnv({ DAILY_CALL_CAP: "2" }); a = ai([GOOD]);
const st = []; for (let i = 0; i < 4; i++) st.push((await run(req("draft", { item }), env, a, b)).status);
assert.deepStrictEqual(st, [200, 200, 429, 429]);

// --- duplicate call guard: same requestId refused (no second charge); a failed call frees the id for retry
b = mkBudget(); env = mkEnv(); a = ai([GOOD]);
assert.strictEqual((await run(req("draft", { item }, { id: "same" }), env, a, b)).status, 200);
assert.strictEqual((await run(req("draft", { item }, { id: "same" }), env, a, b)).status, 409); assert.strictEqual(a.calls.length, 1);
const dup = await Promise.all([run(req("draft", { item }, { id: "twin" }), env, ai([GOOD], undefined, 20), b), run(req("draft", { item }, { id: "twin" }), env, ai([GOOD], undefined, 20), b)]);
assert.deepStrictEqual(dup.map((x) => x.status).sort(), [200, 409], "double-tap while in flight => one call");
let fail = 0; const flaky = { messages: { create: async () => { if (fail++ === 0) throw new Error("sk-ant-SECRET detail"); return { content: [{ type: "text", text: GOOD }], usage: { input_tokens: 10, output_tokens: 10 } }; } } };
b = mkBudget(); r = await run(req("draft", { item }, { id: "retry" }), env, flaky, b); const body = await r.text();
assert.strictEqual(r.status, 502); assert.ok(!body.includes("SECRET")); assert.strictEqual((await b.usage()).spent, 0, "failed call is refunded");
assert.strictEqual((await run(req("draft", { item }, { id: "retry" }), env, flaky, b)).status, 200, "same id can retry after failure");

// --- extract: parses JSON, drops bad dates, rejects non-images, uses haiku; usage endpoint
b = mkBudget(); a = ai(['[{"product":"무선 청소기 (화이트)","due":"2026-12-20"},{"product":"양말","due":"soon"},{"x":1}]']);
j = await (await run(req("extract", { mediaType: "image/jpeg", data: "AAAA" }), env, a, b)).json();
assert.deepStrictEqual(j.items, [{ product: "무선 청소기 (화이트)", due: "2026-12-20" }, { product: "양말", due: null }]); assert.strictEqual(a.calls[0].model, "claude-haiku-5-5");
assert.strictEqual((await run(req("extract", { mediaType: "image/gif", data: "AAAA" }), env, a, b)).status, 400);
assert.ok((await (await run(req("usage", null, { method: "GET" }), env, a, b)).json()).monthUSD > 0);
console.log("worker tests OK");

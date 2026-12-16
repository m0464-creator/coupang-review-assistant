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
assert.strictEqual((await run(req("draft", { item: { ...item, use: "", good: "", bad: "", memo: "" } }), env, a, b)).status, 400); assert.strictEqual(a.calls.length, 0);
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

// --- batch rating flow: picks/rating reach the prompt; no real experience => 400 and no model call (hold); bad values are sanitized
const pitem = { id: 9, product: "휴대용 선풍기", kind: "normal", picks: [{ label: "바람 세기", v: "+" }, { label: "소음", v: "-" }, { label: "x", v: "?" }], rating: 4, period: "일주일쯤" };
a = ai([GOOD]); j = await (await run(req("draft", { item: pitem }, { id: "pk1" }), env, a, mkBudget())).json();
const sent = a.calls[0].messages[0].content;
assert.ok(sent.includes("좋았던 항목(사용자가 직접 선택): 바람 세기") && sent.includes("아쉬웠던 항목(사용자가 직접 선택): 소음") && sent.includes("4/5") && sent.includes("일주일쯤") && !sent.includes("?"), "picks, rating and period are passed");
a = ai([GOOD]); r = await run(req("draft", { item: { id: 10, product: "텀블러", kind: "normal", rating: 5 } }, { id: "pk2" }), env, a, mkBudget());
assert.strictEqual(r.status, 400); assert.strictEqual(a.calls.length, 0, "rating alone is not experience: nothing is sent to the model");
a = ai([GOOD]); await run(req("draft", { item: { ...pitem, rating: 9, period: "임의" } }, { id: "pk3" }), env, a, mkBudget());
assert.ok(/별점\(사용자 입력\): \n/.test(a.calls[0].messages[0].content) && !a.calls[0].messages[0].content.includes("임의") && !a.calls[0].messages[0].content.includes("9/5"), "out-of-range rating / unknown period dropped");
// trial minimum is 200 chars of BODY (notice excluded); a 180-char body is no longer enough
const tr = { ...pitem, kind: "trial", photos: "ready" };
j = await (await run(req("draft", { item: tr }, { id: "t180" }), env, ai(["가".repeat(185)]), mkBudget())).json(); assert.ok(j.errors.some((e) => e.includes("200자")), "185 chars rejected");
j = await (await run(req("draft", { item: tr }, { id: "t205" }), env, ai(["가".repeat(205)]), mkBudget())).json(); assert.deepStrictEqual(j.errors, []);

// --- /options: ids filtered, labels cleaned/deduped/capped, too-few dropped
a = ai(['[{"id":"1","options":["바람 세기","소음","소음","배터리 지속","휴대성","아주아주아주아주아주 긴 항목입니다","무게?"]},{"id":"2","options":["a","b"]},{"id":"zzz","options":["q","w","e"]}]']);
j = await (await run(req("options", { products: [{ id: 1, product: "선풍기" }, { id: 2, product: "물티슈" }] }), env, a, mkBudget())).json();
assert.deepStrictEqual(j.options, { "1": ["바람 세기", "소음", "배터리 지속", "휴대성", "무게"] }); assert.strictEqual(a.calls[0].model, "claude-haiku-5-5");
assert.strictEqual((await run(req("options", { products: [] }), env, ai(["[]"]), mkBudget())).status, 400);

// --- /voice: only mentioned products, labels must come from the offered options, rating validated
a = ai(['[{"id":"1","rating":4,"good":["바람 세기","없는항목"],"bad":["소음","바람 세기"],"note":"밤에 쓰기엔 좀"},{"id":"2","rating":7,"good":[],"bad":[],"note":null},{"id":"9","rating":5,"good":[],"bad":[],"note":"x"}]']);
j = await (await run(req("voice", { transcript: "선풍기 별 네 개 바람 좋고 소음 아쉬워", items: [{ id: 1, product: "선풍기", options: ["바람 세기", "소음"] }, { id: 2, product: "물티슈", options: ["두께"] }] }), env, a, mkBudget())).json();
assert.deepStrictEqual(j.results, [{ id: "1", rating: 4, good: ["바람 세기"], bad: ["소음"], note: "밤에 쓰기엔 좀" }], "unknown labels/ids dropped, empty entries omitted, duplicate good/bad resolved to good");
assert.strictEqual((await run(req("voice", { transcript: "", items: [{ id: 1, product: "a", options: [] }] }), env, ai(["[]"]), mkBudget())).status, 400);
a = ai([GOOD + " 다시 구매하기엔 아쉬워요.", GOOD]);
j = await (await run(req("draft", { item }, { id: "rep" }), env, a, mkBudget())).json(); assert.strictEqual(a.calls.length, 2, "invented repurchase intent triggers a rewrite"); assert.strictEqual(j.text, GOOD);
a = ai(["가".repeat(150)]); j = await (await run(req("draft", { item: tr }, { id: "short" }), env, a, mkBudget())).json();
assert.strictEqual(a.calls.length, 1, "too-short is not padded by a retry"); assert.ok(j.errors.some((e) => e.includes("200자")));
for (const [i, bad] of ["이 구성이라 구매했는데 좋아요.", "경험이 없어서 말씀드리지 않을게요."].entries()) { a = ai([GOOD + " " + bad, GOOD]); await run(req("draft", { item }, { id: "u" + i }), env, a, mkBudget()); assert.strictEqual(a.calls.length, 2, bad); }
assert.ok(!/(이라|라서|해서)\s?(구매|구입)/.test("뚜껑이 잘 닫혀서 가방에 넣기 편했어요") && !/(경험이\s?없|말씀\s?드리지)/.test(GOOD), "good text is not flagged");
console.log("worker tests OK");

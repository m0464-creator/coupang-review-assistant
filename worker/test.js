import assert from "assert";
import { handle } from "./src/index.js";

const ORIGIN = "https://m0464-creator.github.io";
const kv = () => { const m = new Map(); return { get: async (k) => m.get(k) ?? null, put: async (k, v) => void m.set(k, v), m }; };
const mkEnv = (o = {}) => ({ ALLOWED_ORIGIN: ORIGIN, APP_TOKEN: "secret-token-123", MONTHLY_CAP_USD: "3", DAILY_CALL_CAP: "150", STATE: kv(), ...o });
const req = (path, body, { token = "secret-token-123", origin = ORIGIN, method = "POST" } = {}) =>
  new Request("https://api.example/" + path, { method, headers: { authorization: "Bearer " + token, origin, "content-type": "application/json" }, body: method === "POST" ? JSON.stringify(body) : undefined });
const ai = (texts, usage = { input_tokens: 1000, output_tokens: 500 }) => { const calls = []; let i = 0; return { calls, messages: { create: async (p) => { calls.push(p); return { content: [{ type: "text", text: texts[Math.min(i++, texts.length - 1)] }], usage }; } } }; };
const item = { id: 1, product: "텀블러", kind: "normal", use: "출퇴근 때 한 달", good: "뚜껑이 잘 닫혀요", bad: "세척이 번거로워요", who: "", memo: "" };

// auth / origin / lockout
let env = mkEnv();
assert.strictEqual((await handle(req("draft", { item }, { origin: "https://evil.example" }), env, { anthropic: ai(["x"]) })).status, 403);
assert.strictEqual((await handle(req("draft", { item }, { token: "wrong" }), env, { anthropic: ai(["x"]) })).status, 401);
env = mkEnv(); for (let i = 0; i < 20; i++) await handle(req("draft", { item }, { token: "bad" + i }), env, { anthropic: ai(["x"]) });
assert.strictEqual((await handle(req("draft", { item }), env, { anthropic: ai(["x"]) })).status, 429, "locked after 20 failures");

// draft ok: cost charged (sonnet 2/10 per M => 1000*2+500*10 = $0.007)
env = mkEnv(); let a = ai(["한 달 동안 출퇴근길에 들고 다녔는데 뚜껑이 잘 닫혀서 가방에 넣기 편했어요. 다만 세척은 조금 번거로웠어요."]);
let r = await handle(req("draft", { item }), env, { anthropic: a }); let j = await r.json();
assert.strictEqual(r.status, 200); assert.deepStrictEqual(j.errors, []); assert.strictEqual(j.costUSD, 0.007); assert.strictEqual(a.calls[0].model, "claude-sonnet-5-5");
assert.ok(a.calls[0].messages[0].content.includes("출퇴근 때 한 달") && a.calls[0].system.includes("지어내지"));
assert.strictEqual(a.calls[0].temperature, undefined);

// no experience => 400 and no AI call, no cost
a = ai(["x"]); r = await handle(req("draft", { item: { ...item, use: "", good: "", memo: "" } }), env, { anthropic: a });
assert.strictEqual(r.status, 400); assert.strictEqual(a.calls.length, 0);

// quality failure => one retry; link in first answer is replaced
a = ai(["여기서 사세요 https://x.com", "한 달 동안 매일 들고 다녔고 뚜껑이 잘 닫혔어요. 세척이 조금 번거로웠어요."]);
j = await (await handle(req("draft", { item }), env, { anthropic: a })).json();
assert.strictEqual(a.calls.length, 2); assert.strictEqual(j.retried, true); assert.deepStrictEqual(j.errors, []); assert.ok(a.calls[1].messages[0].content.includes("링크"));

// budget cap stops calls before AI is touched
env = mkEnv({ MONTHLY_CAP_USD: "0.005" }); await handle(req("draft", { item }), env, { anthropic: ai(["한 달 동안 매일 들고 다녔어요 정말로요"]) });
a = ai(["x"]); r = await handle(req("draft", { item }), env, { anthropic: a });
assert.strictEqual(r.status, 429); assert.strictEqual(a.calls.length, 0);
assert.ok((await (await handle(req("usage", null, { method: "GET" }), env, { anthropic: a })).json()).monthUSD >= 0.007);

// extract: parses JSON, drops bad dates, rejects non-images, uses haiku
env = mkEnv(); a = ai(['[{"product":"무선 청소기 (화이트)","due":"2026-12-20"},{"product":"양말","due":"soon"},{"x":1}]']);
j = await (await handle(req("extract", { mediaType: "image/jpeg", data: "AAAA" }), env, { anthropic: a })).json();
assert.deepStrictEqual(j.items, [{ product: "무선 청소기 (화이트)", due: "2026-12-20" }, { product: "양말", due: null }]); assert.strictEqual(a.calls[0].model, "claude-haiku-5-5");
assert.strictEqual((await handle(req("extract", { mediaType: "image/gif", data: "AAAA" }), env, { anthropic: a })).status, 400);

// upstream failure does not leak details
const boom = { messages: { create: async () => { throw new Error("sk-ant-SECRET detail"); } } };
r = await handle(req("draft", { item }), mkEnv(), { anthropic: boom }); assert.strictEqual(r.status, 502); assert.ok(!(await r.text()).includes("SECRET"));
console.log("worker tests OK");

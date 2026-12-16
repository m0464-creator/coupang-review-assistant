const assert = require("assert"), L = require("./logic.js");
const T = new Date(2026, 11, 16);

// parse + sort + dedupe
const items = [];
assert.deepStrictEqual(L.importItems(items, "무선 청소기 ~12/20\n텀블러 2026.12.18 마감\n양말 세트\n이어폰 D-1", "normal", T), { added: 4, skipped: 0 });
assert.deepStrictEqual(L.sorted(items, T).map((i) => i.product), ["이어폰", "텀블러", "무선 청소기", "양말 세트"]);
assert.deepStrictEqual(L.importItems(items, "무선  청소기 12/25", "normal", T), { added: 0, skipped: 1 });
assert.strictEqual(L.sorted(items, T)[0].dday, 1);
assert.strictEqual(L.parseList("고장난 날짜 2/31 상품", T)[0].due, null);   // invalid date is not a deadline

// trial due counts invite day
assert.strictEqual(L.trialDue("2026-12-01"), "2026-12-14");

// quality: no memo, link, trial rules, repeated sentence, extra numbers
const base = { id: 1, product: "텀블러", kind: "normal", memo: "한 달 사용", photos: "" };
assert.ok(L.check({ ...base, memo: "" }, "좋아요 좋아요 좋아요", []).errors.length);
assert.ok(L.check(base, "여기서 사세요 https://x.com", []).errors.some((e) => e.includes("링크")));
assert.deepStrictEqual(L.check(base, "한 달 동안 매일 들고 다녔어요", []).errors, []);
const tr = { ...base, kind: "trial" };
assert.ok(L.check(tr, "짧아요 짧아요 짧아요", []).errors.some((e) => e.includes("200자")));
const long = "한 달 동안 매일 들고 다녔어요. ".repeat(12);
assert.ok(L.check(tr, long, []).errors.some((e) => e.includes("사진")));
assert.deepStrictEqual(L.check({ ...tr, photos: "ok" }, long, []).errors, []);
assert.ok(L.check({ ...base, id: 2 }, "한 달 동안 매일 들고 다녔어요", [{ id: 1, draft: "한 달 동안 매일 들고 다녔어요" }]).errors.some((e) => e.includes("같은 문장")));
assert.ok(L.check(base, "한 달 사용했는데 500ml 담겨요, 최고예요", []).warnings.length === 2);
assert.ok(L.finalText(tr, "후기").endsWith(L.TRIAL_NOTICE) && L.finalText(base, "후기") === "후기");

// draft uses only entered text
const d = L.generateDraft({ use: "출퇴근할 때 한 달", good: "뚜껑이 잘 닫혀요\n가벼워요", bad: "세척이 조금 번거로워요", who: "매일 들고 다니는 분" });
assert.ok(d.includes("- 뚜껑이 잘 닫혀요") && d.includes("아쉬운 점") && !/\d+ml/.test(d));

// stats trend
const t = L.trend([{ day: "2026-12-23", score: 130, helpful: 2 }, { day: "2026-12-16", score: 102, helpful: 0 }]);
assert.strictEqual(t[1].dScore, 28);

// stage machine: no real experience => hold (never generated); rating alone is not experience
const mk = (o) => ({ id: 1, product: "선풍기", kind: "normal", status: "todo", memo: "", good: "", bad: "", use: "", picks: [], draft: "", ...o });
assert.strictEqual(L.stage(mk({ rating: 5 })), "hold");
assert.strictEqual(L.stage(mk({ picks: [{ label: "소음", v: "-" }] })), "rate");
assert.strictEqual(L.stage(mk({ picks: [{ label: "소음", v: "-" }], rating: 4 })), "ready");
assert.strictEqual(L.stage(mk({ memo: "기존 메모", rating: 4 })), "ready", "existing memo counts: no question repeated");
const rd = mk({ picks: [{ label: "소음", v: "-" }], rating: 4, draft: "잘 쓰고 있어요. 소음이 조금 아쉬웠어요." });
rd.sig = L.sig(rd); assert.strictEqual(L.stage(rd), "drafted");
rd.status = "copied"; assert.strictEqual(L.stage(rd), "copied");
rd.picks = [...rd.picks, { label: "배터리", v: "+" }]; assert.strictEqual(L.stage(rd), "ready", "changed inputs make the draft stale");
assert.strictEqual(L.stage(mk({ memo: "a", draft: "손으로 쓴 글입니다" })), "drafted", "legacy hand-written drafts keep working");
// trial: 200 chars of body (notice excluded)
const trl = mk({ kind: "trial", picks: [{ label: "소음", v: "-" }], photos: "ready" });
assert.ok(L.check(trl, "가".repeat(199), []).errors.some((e) => e.includes("200자")));
assert.deepStrictEqual(L.check(trl, "가".repeat(200), []).errors, []);
console.log("logic tests OK");

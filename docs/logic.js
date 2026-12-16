// Pure logic (no DOM). Used by index.html in the browser and by tests in node.
(function (root) {
  const TRIAL_NOTICE = "※ 쿠팡 체험단으로 제품을 제공받아 작성한 후기입니다.";
  const TRIAL_MIN = 200, TRIAL_MAX = 700;
  const AD_WORDS = ["최고","무조건","강추","인생","완벽","1등","대박","역대급"];
  const HEALTH_WORDS = ["치료","완치","효능","효과가 입증","질병"];
  const DAY = 86400000;
  const PERIODS = ["하루~이틀", "일주일쯤", "2~3주", "한 달 이상"];
  const DEFAULT_OPTS = ["품질", "디자인", "사용 편의", "크기·무게", "가격 대비", "포장·배송"];   // fallback when the AI option list is unavailable

  const normKey = (s) => s.replace(/[^\p{L}\p{N}]+/gu, "").toLowerCase();   // \W would strip Hangul in JS
  const ymd = (d) => d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
  const parseYmd = (s) => { const [y, m, d] = s.split("-").map(Number); return new Date(y, m - 1, d); };
  const daysUntil = (due, today) => Math.round((parseYmd(due) - parseYmd(ymd(today))) / DAY);

  // One product per line, optional deadline: YYYY.MM.DD, MM/DD, D-5, N일 남음
  function parseList(text, today) {
    today = today || new Date(); const out = [];
    for (let line of text.split(/\r?\n/)) {
      line = line.replace(/^[\s|·\-•]+|[\s|·\-•]+$/g, "");
      if (!line) continue;
      let due = null, rest = line, m;
      if ((m = line.match(/D-(\d+)|(\d+)\s*일\s*(?:남음|후)/i))) {
        due = ymd(new Date(parseYmd(ymd(today)).getTime() + Number(m[1] || m[2]) * DAY)); rest = line.replace(m[0], "");
      } else if ((m = line.match(/(?:(\d{4})[.\-/])?(\d{1,2})[.\-/](\d{1,2})/))) {
        let y = m[1] ? +m[1] : today.getFullYear(); const mo = +m[2], d = +m[3];
        let dt = new Date(y, mo - 1, d);
        if (dt.getMonth() === mo - 1) {                       // valid calendar date
          if (!m[1] && dt < new Date(today.getTime() - 30 * DAY)) dt = new Date(y + 1, mo - 1, d);
          due = ymd(dt); rest = line.replace(m[0], "");
        }
      }
      const product = rest.replace(/(마감|까지|작성\s*기한|~)/g, " ").replace(/\s{2,}/g, " ").replace(/^[\s|·\-•:,]+|[\s|·\-•:,]+$/g, "");
      if (product) out.push({ product, due });
    }
    return out;
  }

  function importItems(items, text, kind, today) {
    let added = 0, skipped = 0; const seen = new Set(items.map((i) => i.key));
    for (const { product, due } of parseList(text, today)) {
      const key = normKey(product);
      if (seen.has(key)) { skipped++; continue; }
      seen.add(key); added++;
      items.push({ id: Date.now() + added, key, product, due, kind, status: "todo", memo: "", photos: "", draft: "", doneOn: null });
    }
    return { added, skipped };
  }

  // Overdue first, then nearest deadline, unknown deadline last.
  function sorted(items, today) {
    return items.filter((i) => i.status !== "done").map((i) => Object.assign({}, i, { dday: i.due ? daysUntil(i.due, today || new Date()) : null }))
      .sort((a, b) => (a.dday === null) - (b.dday === null) || (a.dday || 0) - (b.dday || 0) || a.id - b.id);
  }

  const trialDue = (invitedOn) => ymd(new Date(parseYmd(invitedOn).getTime() + 13 * DAY)); // 14 days incl. invite day

  // Draft from ONLY what the user entered. Never adds facts.
  function generateDraft(f) {
    const L = (s) => (s || "").split(/\n+/).map((x) => x.trim()).filter(Boolean);
    const out = [];
    out.push(f.use ? f.use.trim().replace(/[.。]$/, "") + " 써 봤어요." : "직접 써 본 후기예요.");
    const pk = (v) => (f.picks || []).filter((p) => p.v === v).map((p) => p.label + (v === "+" ? "이(가) 좋았어요" : "이(가) 아쉬웠어요"));
    const good = L(f.good).concat(pk("+")), bad = L(f.bad).concat(pk("-"));
    if (good.length) out.push("좋았던 점\n" + good.map((x) => "- " + x).join("\n"));
    if (bad.length) out.push("아쉬운 점\n" + bad.map((x) => "- " + x).join("\n"));
    if (f.who && f.who.trim()) out.push("이런 분께 맞아요: " + f.who.trim());
    return out.join("\n\n");
  }

  function claudePrompt(item, f) {
    return "쿠팡 구매후기를 써 주세요. 아래 '내 경험'에 있는 사실만 쓰고, 없는 내용·수치·비교는 지어내지 마세요. " +
      "블로그 말투(해요체, 담백, 과장 광고 문구 금지), 링크 금지, 장점만 쓰지 말고 아쉬운 점도 반영. " +
      (item.kind === "trial" ? "체험단 후기이므로 200자 이상 700자 이내로, 대가성 문구는 제가 따로 붙입니다.\n" : "3~8문장.\n") +
      "상품: " + item.product + "\n사용: " + (f.use || "") + "\n좋았던 점: " + (f.good || "").replace(/\n/g, ", ") +
      "\n아쉬운 점: " + (f.bad || "").replace(/\n/g, ", ") + "\n추천 대상: " + (f.who || "") + "\n메모: " + (item.memo || "");
  }

  // Real experience = typed/dictated text or at least one tapped 👍/👎. Without it an item is on hold and never sent to the AI.
  const hasText = (it) => !!((it.memo || "") + (it.use || "") + (it.good || "") + (it.bad || "")).trim();
  const hasExperience = (it) => hasText(it) || (it.picks || []).length > 0;
  const sig = (it) => JSON.stringify([it.rating || 0, it.picks || [], it.period || "", it.use || "", it.good || "", it.bad || "", it.who || "", it.memo || "", it.kind]);
  // hold -> rate -> ready -> (review | drafted | copied) -> done. A draft goes stale (back to ready) when the inputs change.
  function stage(it) {
    if (it.status === "done") return "done";
    if (!hasExperience(it)) return "hold";
    if (it.draft && it.draft.trim() && (!it.sig || it.sig === sig(it))) return check(it, it.draft, []).errors.length ? "review" : it.status === "copied" ? "copied" : "drafted";
    return it.rating ? "ready" : "rate";
  }

  const sentences = (t) => t.split(/[.!?\n]+/).map((s) => s.trim()).filter((s) => s.length >= 12);

  // Returns {errors, warnings}. Errors block 'copy'.
  function check(item, text, history) {
    const errors = [], warnings = [], t = (text || "").trim();
    if (!hasExperience(item)) errors.push("실제 사용 경험이 없어요. 경험이 없으면 후기를 쓰지 않아요.");
    if (!t) { errors.push("후기 내용이 비어 있어요."); return { errors, warnings }; }
    if (/https?:\/\/|www\.|\.com\b|\.co\.kr\b/i.test(t)) errors.push("링크/URL이 있어요(쿠팡 운영원칙상 금지).");
    const mine = new Set(sentences(t));
    for (const h of history || []) {
      if (h.id === item.id || !h.draft) continue;
      const dup = sentences(h.draft).find((s) => mine.has(s));
      if (dup) { errors.push("다른 후기와 같은 문장이 있어요: \"" + dup + "\""); break; }
    }
    const full = item.kind === "trial" ? t + "\n\n" + TRIAL_NOTICE : t;
    if (item.kind === "trial") {
      if (t.length < TRIAL_MIN) errors.push("체험단 후기 본문은 " + TRIAL_MIN + "자 이상이어야 해요(대가성 문구 제외, 현재 " + t.length + "자). 항목을 더 선택하거나 메모를 추가하세요.");
      if (full.length > TRIAL_MAX) warnings.push("체험단 후기는 " + TRIAL_MAX + "자 이내를 권장해요(현재 " + full.length + "자).");
      if (!(item.photos || "").trim()) errors.push("체험단 후기는 실제 상품 사진이 필수예요. 사진을 찍어 쿠팡에 올릴 준비가 되면 '사진 준비됨'을 체크하세요.");
    }
    const ad = AD_WORDS.filter((w) => t.includes(w)); if (ad.length) warnings.push("과장 표현: " + ad.join(", "));
    const hl = HEALTH_WORDS.filter((w) => t.includes(w)); if (hl.length) warnings.push("건강/의료 효능 표현은 피하세요: " + hl.join(", "));
    const src = (item.memo || "") + (item.use || "") + (item.good || "") + (item.bad || "") + (item.who || "") + item.product + (item.picks || []).map((p) => p.label).join(" ") + (item.period || "") + (item.rating || "");
    const extra = (t.match(/\d+[\d.,]*/g) || []).filter((n) => !src.includes(n));
    if (extra.length) warnings.push("메모에 없는 숫자예요. 경험한 게 맞는지 확인하세요: " + [...new Set(extra)].join(", "));
    return { errors, warnings };
  }

  const finalText = (item, text) => item.kind === "trial" && !text.includes(TRIAL_NOTICE) ? text.trim() + "\n\n" + TRIAL_NOTICE : text.trim();

  function trend(stats) {
    return stats.slice().sort((a, b) => a.day.localeCompare(b.day)).map((s, i, a) => Object.assign({}, s, i ? { dScore: s.score - a[i - 1].score, dHelpful: s.helpful - a[i - 1].helpful } : {}));
  }

  const api = { parseList, importItems, sorted, trialDue, generateDraft, claudePrompt, check, finalText, trend, hasText, hasExperience, sig, stage, PERIODS, DEFAULT_OPTS, normKey, ymd, TRIAL_NOTICE };
  if (typeof module !== "undefined") module.exports = api; else root.CRA = api;
})(typeof self !== "undefined" ? self : this);

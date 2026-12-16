// Spend/rate state. Runs inside one Durable Object, so calls are serialized: concurrent requests cannot overshoot the cap.
// `storage` needs async get(key) / put(key, value). Kept free of Cloudflare imports so node tests can use a Map.
const kst = () => new Date(Date.now() + 9 * 3600e3).toISOString();
const month = () => kst().slice(0, 7), day = () => kst().slice(0, 10);
const REQ_TTL_MS = 10 * 60 * 1000, AUTH_FAIL_LOCK = 20;

export class BudgetCore {
  constructor(storage) { this.s = storage; }
  async _n(k) { return Number((await this.s.get(k)) || 0); }

  // Reserve the worst-case cost BEFORE calling the model; refuse if it would pass the cap.
  async reserve({ amount, cap, dayCap }) {
    const sk = "spend:" + month(), ck = "calls:" + day();
    const spent = await this._n(sk), calls = await this._n(ck);
    if (spent + amount > cap || calls >= dayCap) return { ok: false, spent, calls };
    await this.s.put(sk, spent + amount); await this.s.put(ck, calls + 1);
    return { ok: true, spent: spent + amount, calls: calls + 1 };
  }
  // Replace the reservation with the real cost (actual=0 refunds a failed call).
  async settle({ reserved, actual }) {
    const sk = "spend:" + month(); await this.s.put(sk, Math.max(0, (await this._n(sk)) - reserved + actual));
  }
  async usage() { return { spent: await this._n("spend:" + month()), calls: await this._n("calls:" + day()) }; }

  async authLocked() { return (await this._n("authfail:" + day())) >= AUTH_FAIL_LOCK; }
  async authFail() { const k = "authfail:" + day(); await this.s.put(k, (await this._n(k)) + 1); }

  // Duplicate-call guard: the same requestId within 10 minutes is refused (only the id + time are stored, never content).
  async begin(id) {
    const now = Date.now(), reqs = (await this.s.get("reqs")) || {};
    for (const k of Object.keys(reqs)) if (now - reqs[k] > REQ_TTL_MS) delete reqs[k];
    if (reqs[id]) { await this.s.put("reqs", reqs); return false; }
    reqs[id] = now; await this.s.put("reqs", reqs); return true;
  }
  async end(id, ok) { if (ok) return; const reqs = (await this.s.get("reqs")) || {}; delete reqs[id]; await this.s.put("reqs", reqs); } // failed => user may retry
}

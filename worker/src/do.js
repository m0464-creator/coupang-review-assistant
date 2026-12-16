import { DurableObject } from "cloudflare:workers";
import { BudgetCore } from "./budget.js";

export class Budget extends DurableObject {
  constructor(ctx, env) { super(ctx, env); this.core = new BudgetCore(ctx.storage); }
  reserve(a) { return this.core.reserve(a); }
  settle(a) { return this.core.settle(a); }
  usage() { return this.core.usage(); }
  authLocked() { return this.core.authLocked(); }
  authFail() { return this.core.authFail(); }
  begin(id) { return this.core.begin(id); }
  end(id, ok) { return this.core.end(id, ok); }
}

"""CLI: python -m cra <command>"""
import json, sys
from . import core, web

def main(a):
    cmd = a[0] if a else "help"; c = core.db()
    if cmd == "serve": web.serve(int(a[1]) if len(a) > 1 else 8765)
    elif cmd == "import": print(core.import_list(c, sys.stdin.read(), a[1] if len(a) > 1 else "normal"))
    elif cmd == "list":
        for r in core.list_reviews(c):
            print(r["id"], r["due"] or "-", "D" + str(r["dday"]) if r["dday"] is not None else "", r["status"], r["kind"], r["product"])
    elif cmd == "need-draft": print(json.dumps(core.needs_draft(c), ensure_ascii=False, indent=1))  # input for Claude
    elif cmd == "set-draft": core.set_draft(c, int(a[1]), open(a[2], encoding="utf-8").read()); print("ok")
    elif cmd == "stats":
        for r in core.stats_trend(c):
            print(r["day"], "점수", r["score"], r.get("d_score", ""), "도움", r["helpful"], r.get("d_helpful", ""),
                  "랭킹", r["rank"], f'작성 {r["written"]}/{r["writable"]}')
    elif cmd == "guard":  # exit 75 = blog is running, do not start Coupang browser work
        busy = core.blog_busy(); print("BLOG_BUSY" if busy else "BLOG_IDLE"); sys.exit(75 if busy else 0)
    else: print(__doc__)

main(sys.argv[1:])

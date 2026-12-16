"""Local review manager (mobile-friendly page). Binds to 127.0.0.1 only; no network calls out."""
import json, sys
from http.server import BaseHTTPRequestHandler, HTTPServer
from . import core

PAGE = """<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1">
<title>쿠팡 후기</title><script src="https://telegram.org/js/telegram-web-app.js"></script><style>body{font:15px sans-serif;max-width:720px;margin:auto;padding:8px}
.c{border:1px solid #ccc;border-radius:8px;padding:8px;margin:8px 0}.u{background:#fff3f3}textarea{width:100%;box-sizing:border-box}
button{margin:2px}small{color:#666}</style>
<h2>쿠팡 후기 <small id=st></small></h2>
<details><summary>목록 붙여넣기 / 체험단 / 성과</summary>
<textarea id=paste rows=5 placeholder="상품명 + 마감일 (한 줄에 하나)"></textarea>
<button onclick="imp('normal')">일반 추가</button><button onclick="imp('trial')">체험단 추가</button><br>
성과: 점수<input id=sc size=5> 도움<input id=hp size=3> 랭킹<input id=rk size=8> 작성<input id=wr size=3> 가능<input id=wb size=3>
<button onclick="stat()">기록</button></details><div id=l></div>
<script>
const $=i=>document.getElementById(i);
const tg=window.Telegram&&Telegram.WebApp;if(tg)tg.ready();
async function api(p,b){const r=await fetch(p,{method:b?'POST':'GET',body:b?JSON.stringify(b):null,headers:{'X-Init-Data':tg?tg.initData:''}});return r.json()}
async function load(){const d=await api('/api/list');$('st').textContent=d.length+'건';
$('l').innerHTML=d.map(r=>`<div class="c ${r.dday!==null&&r.dday<=3?'u':''}"><b>${esc(r.product)}</b>
${r.kind=='trial'?'[체험단]':''} <small>${r.due||'마감 미정'} ${r.dday===null?'':'D'+(r.dday>=0?'-':'+')+Math.abs(r.dday)} · ${r.status}</small>
<textarea id=n${r.id} rows=2 placeholder="실제 사용 경험 메모 (이게 없으면 초안을 쓰지 않아요)">${esc(r.note)}</textarea>
<input id=p${r.id} value="${esc(r.photos)}" placeholder="사진 파일명(체험단 필수, 기기 밖으로 안 보냄)" size=30>
<button onclick="note(${r.id})">메모 저장</button>
${r.draft?`<textarea id=d${r.id} rows=6>${esc(r.draft)}</textarea><button onclick="dr(${r.id})">초안 수정 저장</button>
<button onclick="ap(${r.id})">승인</button>`:''}
${r.status=='approved'?`<button onclick="cp(${r.id})">문구 복사</button><button onclick="dn(${r.id})">제출 완료</button>`:''}</div>`).join('')}
function esc(s){return String(s).replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]))}
async function imp(k){const r=await api('/api/import',{text:$('paste').value,kind:k});alert('추가 '+r.added+' / 중복 '+r.skipped);$('paste').value='';load()}
async function note(i){await api('/api/note',{id:i,note:$('n'+i).value,photos:$('p'+i).value});load()}
async function dr(i){await api('/api/draft',{id:i,draft:$('d'+i).value});load()}
async function ap(i){const r=await api('/api/approve',{id:i});if(r.error)alert(r.error);load()}
async function cp(i){const r=await api('/api/text?id='+i);await navigator.clipboard.writeText(r.text);alert('복사했어요. 쿠팡에 붙여넣고 제출은 직접 해주세요.')}
async function dn(i){await api('/api/done',{id:i});load()}
async function stat(){await api('/api/stats',{score:+$('sc').value,helpful:+$('hp').value,rank:+$('rk').value,written:+$('wr').value,writable:+$('wb').value});alert('기록됨')}
load()</script>"""

def make_handler(path=None, bot_token=None, owner_id=None):
    """With bot_token+owner_id every /api call must carry a valid Telegram initData header (Mini App mode)."""
    class H(BaseHTTPRequestHandler):
        def log_message(self, *a): pass
        def _authed(self):
            if not bot_token: return True   # local-only mode (127.0.0.1)
            return core.verify_init_data(self.headers.get("X-Init-Data", ""), bot_token, owner_id)
        def _send(self, obj, ctype="application/json"):
            body = (obj if isinstance(obj, str) else json.dumps(obj, ensure_ascii=False)).encode()
            self.send_response(200); self.send_header("Content-Type", ctype + "; charset=utf-8")
            self.send_header("Content-Length", str(len(body))); self.end_headers(); self.wfile.write(body)
        def do_GET(self):
            c = core.db(path)
            if self.path == "/": return self._send(PAGE, "text/html")
            if not self._authed(): return self.send_error(401)
            if self.path == "/api/list": return self._send(core.list_reviews(c))
            if self.path.startswith("/api/text?id="):
                return self._send({"text": core.final_text(c, int(self.path.split("=")[1]))})
            self.send_error(404)
        def do_POST(self):
            if not self._authed(): return self.send_error(401)
            c = core.db(path); b = json.loads(self.rfile.read(int(self.headers.get("Content-Length", 0))) or b"{}")
            try:
                if self.path == "/api/import":
                    a, s = core.import_list(c, b["text"], b.get("kind", "normal")); return self._send({"added": a, "skipped": s})
                if self.path == "/api/note": core.set_note(c, b["id"], b["note"], b.get("photos"))
                elif self.path == "/api/draft": core.set_draft(c, b["id"], b["draft"])
                elif self.path == "/api/approve": core.approve(c, b["id"])
                elif self.path == "/api/done": core.mark_done(c, b["id"])
                elif self.path == "/api/stats": core.record_stats(c, b["score"], b["helpful"], b["rank"], b["written"], b["writable"])
                else: return self.send_error(404)
                self._send({"ok": True})
            except ValueError as e:
                self._send({"error": str(e)})
    return H

def serve(port=8765):
    import os
    tok, owner = os.environ.get("CRA_BOT_TOKEN"), os.environ.get("CRA_OWNER_ID")
    if bool(tok) != bool(owner): sys.exit("CRA_BOT_TOKEN and CRA_OWNER_ID must be set together")
    # Only Mini App mode (token + owner check) may listen beyond localhost, e.g. behind a tunnel on 127.0.0.1 anyway.
    print(f"http://127.0.0.1:{port}", "(Mini App auth ON)" if tok else "(local only)")
    HTTPServer(("127.0.0.1", port), make_handler(None, tok, owner)).serve_forever()

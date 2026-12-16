"""Coupang review assistant core. Standard library only. Independent of the blog system."""
import glob, os, re, sqlite3
from datetime import date, datetime, timedelta

DB_PATH = os.environ.get("CRA_DB", os.path.join(os.path.dirname(__file__), "..", "data", "cra.sqlite"))
TRIAL_NOTICE = "※ 쿠팡 체험단으로 제품을 제공받아 작성한 후기입니다."
# Read-only check of the blog system's lock files; never writes or deletes them.
BLOG_LOCKS = ["C:/AI_Assistant/taraelog-worker.lock", "C:/AI_Assistant/naver-ledger/naver-worker.lock"]

_LINK = re.compile(r"https?://|www\.|\.com\b|\.co\.kr\b", re.I)

def check_text(draft):
    """Coupang review policy: no links / purchase-inducing URLs in a review. Returns list of problems."""
    return ["링크/URL 포함: 쿠팡 상품평 운영원칙상 구매 유도 링크 금지"] if _LINK.search(draft) else []

SCHEMA = """
CREATE TABLE IF NOT EXISTS reviews(
 id INTEGER PRIMARY KEY, key TEXT UNIQUE, product TEXT NOT NULL, due TEXT,
 kind TEXT NOT NULL DEFAULT 'normal',      -- normal | trial
 status TEXT NOT NULL DEFAULT 'todo',      -- todo | drafted | approved | done
 note TEXT NOT NULL DEFAULT '', photos TEXT NOT NULL DEFAULT '', draft TEXT NOT NULL DEFAULT '',
 skip_reason TEXT NOT NULL DEFAULT '', done_on TEXT);
CREATE TABLE IF NOT EXISTS trials(
 id INTEGER PRIMARY KEY, review_id INTEGER, selected_on TEXT, received_on TEXT, write_due TEXT);
CREATE TABLE IF NOT EXISTS stats(
 day TEXT PRIMARY KEY, score INTEGER, helpful INTEGER, rank INTEGER, written INTEGER, writable INTEGER);
"""

def db(path=None):
    path = path or DB_PATH
    os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
    c = sqlite3.connect(path); c.row_factory = sqlite3.Row; c.executescript(SCHEMA); return c

def norm_key(product):
    return re.sub(r"[\s\W_]+", "", product).lower()

_DATE = re.compile(r"(?:(\d{4})[.\-/])?(\d{1,2})[.\-/](\d{1,2})")
_DDAY = re.compile(r"D-(\d+)|(\d+)\s*일\s*(?:남음|후)", re.I)

def parse_list(text, today=None):
    """Tolerant parser: one product per line, optional deadline (YYYY.MM.DD, MM/DD, D-5, N일 남음).
    Returns [(product, due_iso_or_None)]. Lines it cannot read are returned with due=None."""
    today = today or date.today(); out = []
    for line in text.splitlines():
        line = line.strip(" \t|·-•")
        if not line:
            continue
        due, rest = None, line
        m = _DDAY.search(line)
        if m:
            due = (today + timedelta(days=int(m.group(1) or m.group(2)))).isoformat()
            rest = _DDAY.sub("", line)
        else:
            m = _DATE.search(line)
            if m:
                y, mo, d = m.group(1), int(m.group(2)), int(m.group(3))
                try:
                    if y:
                        due_d = date(int(y), mo, d)
                    else:
                        due_d = date(today.year, mo, d)
                        if due_d < today - timedelta(days=30):
                            due_d = date(today.year + 1, mo, d)
                    due = due_d.isoformat(); rest = line[:m.start()] + line[m.end():]
                except ValueError:
                    pass
        product = re.sub(r"(마감|까지|작성\s*기한|~|\(\s*\)|\[\s*\])", " ", rest)
        product = re.sub(r"\s{2,}", " ", product).strip(" \t|·-•:,")
        if product:
            out.append((product, due))
    return out

def import_list(conn, text, kind="normal", today=None):
    added = skipped = 0
    for product, due in parse_list(text, today):
        try:
            conn.execute("INSERT INTO reviews(key,product,due,kind) VALUES(?,?,?,?)",
                         (norm_key(product), product, due, kind)); added += 1
        except sqlite3.IntegrityError:
            skipped += 1   # duplicate prevention
    conn.commit(); return added, skipped

def list_reviews(conn, today=None, include_done=False):
    today = today or date.today()
    rows = [dict(r) for r in conn.execute("SELECT * FROM reviews" + ("" if include_done else " WHERE status!='done'"))]
    for r in rows:
        r["dday"] = (date.fromisoformat(r["due"]) - today).days if r["due"] else None
    # nearest deadline first; overdue before everything; unknown deadline last
    rows.sort(key=lambda r: (r["dday"] is None, r["dday"] if r["dday"] is not None else 0, r["id"]))
    return rows

def set_note(conn, rid, note, photos=None):
    conn.execute("UPDATE reviews SET note=?, photos=COALESCE(?,photos) WHERE id=?", (note.strip(), photos, rid)); conn.commit()

def needs_draft(conn):
    """Only items with a user note qualify: no note = no experience record = no draft (no fabrication)."""
    return [dict(r) for r in conn.execute(
        "SELECT * FROM reviews WHERE status='todo' AND TRIM(note)!='' ORDER BY due IS NULL, due")]

def _sentences(t):
    return {s.strip() for s in re.split(r"[.!?\n]+", t) if len(s.strip()) >= 12}

def repeated_sentence(conn, rid, draft):
    """First sentence (>=12 chars) that already appears in another review's draft, else None."""
    mine = _sentences(draft)
    for r in conn.execute("SELECT draft FROM reviews WHERE id!=? AND draft!=''", (rid,)):
        hit = mine & _sentences(r["draft"])
        if hit:
            return sorted(hit)[0]
    return None

def stats_trend(conn):
    """Rows oldest->newest with change in score/helpful since the previous record."""
    rows = [dict(r) for r in conn.execute("SELECT * FROM stats ORDER BY day")]
    for prev, cur in zip(rows, rows[1:]):
        cur["d_score"] = cur["score"] - prev["score"]; cur["d_helpful"] = cur["helpful"] - prev["helpful"]
    return rows

def set_draft(conn, rid, draft):
    r = conn.execute("SELECT note FROM reviews WHERE id=?", (rid,)).fetchone()
    if not r or not r["note"].strip():
        raise ValueError("note is empty: refusing to draft without a recorded experience")
    if check_text(draft):
        raise ValueError("; ".join(check_text(draft)))
    dup = repeated_sentence(conn, rid, draft)
    if dup:
        raise ValueError(f"다른 후기와 같은 문장이 있어요(반복 게시물 방지): {dup}")
    conn.execute("UPDATE reviews SET draft=?, status='drafted' WHERE id=?", (draft.strip(), rid)); conn.commit()

TRIAL_MIN, TRIAL_MAX = 200, 700   # Coupang trial FAQ: min 200 chars, 700 recommended max, photo required

def trial_due(invited_on):
    """Review deadline: within 14 days counting the invite day (FAQ), i.e. invite date + 13 days."""
    return (date.fromisoformat(invited_on) + timedelta(days=13)).isoformat()

def approve(conn, rid):
    r = conn.execute("SELECT draft,kind,photos FROM reviews WHERE id=?", (rid,)).fetchone()
    if not r or not r["draft"].strip():
        raise ValueError("no draft to approve")
    if r["kind"] == "trial":
        n = len(final_text(conn, rid))
        if n < TRIAL_MIN:
            raise ValueError(f"체험단 후기는 {TRIAL_MIN}자 이상이어야 해요(현재 {n}자)")
        if not r["photos"].strip():
            raise ValueError("체험단 후기는 상품 사진이 필수예요(사진 칸에 파일명을 적어 주세요)")
    conn.execute("UPDATE reviews SET status='approved' WHERE id=?", (rid,)); conn.commit()

def final_text(conn, rid):
    """Text to paste into Coupang. Trial reviews always carry the compensation notice."""
    r = conn.execute("SELECT draft,kind FROM reviews WHERE id=?", (rid,)).fetchone()
    t = r["draft"].strip()
    if r["kind"] == "trial" and TRIAL_NOTICE not in t:
        t += "\n\n" + TRIAL_NOTICE
    return t

def mark_done(conn, rid, today=None):
    conn.execute("UPDATE reviews SET status='done', done_on=? WHERE id=?",
                 ((today or date.today()).isoformat(), rid)); conn.commit()

def add_trial(conn, product, selected_on, received_on, write_due=None):
    write_due = write_due or trial_due(selected_on)
    key = norm_key(product)
    row = conn.execute("SELECT id FROM reviews WHERE key=?", (key,)).fetchone()
    if row:
        rid = row["id"]; conn.execute("UPDATE reviews SET kind='trial', due=? WHERE id=?", (write_due, rid))
    else:
        rid = conn.execute("INSERT INTO reviews(key,product,due,kind) VALUES(?,?,?,'trial')",
                           (key, product, write_due, )).lastrowid
    conn.execute("INSERT INTO trials(review_id,selected_on,received_on,write_due) VALUES(?,?,?,?)",
                 (rid, selected_on, received_on, write_due)); conn.commit(); return rid

def record_stats(conn, score, helpful, rank, written, writable, day=None):
    conn.execute("INSERT OR REPLACE INTO stats VALUES(?,?,?,?,?,?)",
                 ((day or date.today()).isoformat(), score, helpful, rank, written, writable)); conn.commit()

def build_reminder(conn, today=None, within=3):
    """Text listing unfinished reviews due within `within` days (overdue included); None if nothing to say."""
    rows = [r for r in list_reviews(conn, today) if r["dday"] is not None and r["dday"] <= within]
    if not rows:
        return None
    lines = [("⚠️ 기한 지남" if r["dday"] < 0 else f"D-{r['dday']}") + f" · {'[체험단] ' if r['kind']=='trial' else ''}{r['product']}"
             for r in rows]
    return "쿠팡 후기 마감 임박\n" + "\n".join(lines)

def send_telegram(token, chat_id, text):
    import json, urllib.request
    req = urllib.request.Request(f"https://api.telegram.org/bot{token}/sendMessage",
                                 json.dumps({"chat_id": chat_id, "text": text}).encode(),
                                 {"Content-Type": "application/json"})
    return json.loads(urllib.request.urlopen(req, timeout=15).read()).get("ok", False)

def verify_init_data(init_data, bot_token, allowed_user_id, max_age=3600, now=None):
    """Validate Telegram Mini App initData (HMAC per Telegram docs) and that it is the owner. Returns True/False."""
    import hashlib, hmac, json, time
    from urllib.parse import parse_qsl
    try:
        pairs = dict(parse_qsl(init_data, keep_blank_values=True))
        got = pairs.pop("hash")
        check = "\n".join(f"{k}={pairs[k]}" for k in sorted(pairs))
        secret = hmac.new(b"WebAppData", bot_token.encode(), hashlib.sha256).digest()
        ok = hmac.compare_digest(hmac.new(secret, check.encode(), hashlib.sha256).hexdigest(), got)
        fresh = (now or time.time()) - int(pairs["auth_date"]) <= max_age
        return ok and fresh and json.loads(pairs["user"])["id"] == int(allowed_user_id)
    except (KeyError, ValueError):
        return False

def blog_busy(patterns=None):
    """True if a blog worker lock exists. Read-only."""
    return any(glob.glob(p, recursive=True) for p in (patterns or BLOG_LOCKS))

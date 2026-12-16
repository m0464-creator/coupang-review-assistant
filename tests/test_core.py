import os, sys, tempfile, unittest
from datetime import date
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from cra import core

T = date(2026, 12, 16)

class Core(unittest.TestCase):
    def setUp(self):
        self.c = core.db(os.path.join(tempfile.mkdtemp(), "t.sqlite"))

    def test_parse_and_sort_by_deadline(self):
        n, _ = core.import_list(self.c, "무선 청소기 ~12/20\n텀블러 2026.12.18 마감\n양말 세트\n이어폰 D-1", today=T)
        self.assertEqual(n, 4)
        names = [r["product"] for r in core.list_reviews(self.c, today=T)]
        self.assertEqual(names, ["이어폰", "텀블러", "무선 청소기", "양말 세트"])  # undated last

    def test_duplicate_prevented(self):
        core.import_list(self.c, "무선 청소기 12/20", today=T)
        self.assertEqual(core.import_list(self.c, "무선  청소기 12/25", today=T), (0, 1))

    def test_no_note_no_draft(self):
        core.import_list(self.c, "텀블러 12/20", today=T)
        self.assertEqual(core.needs_draft(self.c), [])
        with self.assertRaises(ValueError): core.set_draft(self.c, 1, "초안")
        core.set_note(self.c, 1, "한 달 써봄, 뚜껑이 뻑뻑")
        self.assertEqual(len(core.needs_draft(self.c)), 1)

    def test_approve_needs_draft_and_trial_notice(self):
        core.add_trial(self.c, "에어프라이어", "2026-12-01", "2026-12-05", "2026-12-20")
        core.set_note(self.c, 1, "3번 사용"); core.set_draft(self.c, 1, "잘 써요")
        with self.assertRaises(ValueError): core.approve(self.c, 1)          # < 200 chars
        core.set_draft(self.c, 1, "일주일 동안 세 번 사용했어요. " * 12)
        with self.assertRaises(ValueError): core.approve(self.c, 1)          # no photo
        core.set_note(self.c, 1, "3번 사용", "photo1.jpg")
        core.approve(self.c, 1)
        self.assertIn(core.TRIAL_NOTICE, core.final_text(self.c, 1))
        core.mark_done(self.c, 1, T)
        self.assertEqual(core.list_reviews(self.c, today=T), [])

    def test_link_rejected(self):
        core.import_list(self.c, "텀블러 12/20", today=T); core.set_note(self.c, 1, "써봄")
        with self.assertRaises(ValueError): core.set_draft(self.c, 1, "여기서 사세요 https://link.coupang.com/x")

    def test_repeated_sentence_rejected_and_stats_trend(self):
        core.import_list(self.c, "텀블러 12/20\n청소기 12/21", today=T)
        core.set_note(self.c, 1, "a"); core.set_note(self.c, 2, "b")
        core.set_draft(self.c, 1, "한 달 동안 매일 들고 다녔어요. 뚜껑이 조금 뻑뻑해요")
        with self.assertRaises(ValueError): core.set_draft(self.c, 2, "한 달 동안 매일 들고 다녔어요. 흡입력은 좋아요")
        core.set_draft(self.c, 2, "흡입력은 좋은 편이에요")
        core.record_stats(self.c, 102, 0, 7499608, 9, 63, date(2026, 12, 16))
        core.record_stats(self.c, 130, 2, 7000000, 12, 60, date(2026, 12, 23))
        t = core.stats_trend(self.c); self.assertEqual((t[1]["d_score"], t[1]["d_helpful"]), (28, 2))

    def test_reminder(self):
        self.assertIsNone(core.build_reminder(self.c, T))
        core.import_list(self.c, "텀블러 12/17\n청소기 12/30\n양말 12/14", today=T)
        m = core.build_reminder(self.c, T)
        self.assertIn("D-1 · 텀블러", m); self.assertIn("기한 지남 · 양말", m); self.assertNotIn("청소기", m)

    def test_trial_due_counts_invite_day(self):
        self.assertEqual(core.trial_due("2026-12-01"), "2026-12-14")  # 14 days incl. invite day

    def test_telegram_init_data(self):
        import hashlib, hmac, json
        from urllib.parse import urlencode
        tok, uid = "123:ABC", 42
        f = {"auth_date": "1000", "user": json.dumps({"id": uid})}
        chk = "\n".join(f"{k}={f[k]}" for k in sorted(f))
        sec = hmac.new(b"WebAppData", tok.encode(), hashlib.sha256).digest()
        f["hash"] = hmac.new(sec, chk.encode(), hashlib.sha256).hexdigest()
        s = urlencode(f)
        self.assertTrue(core.verify_init_data(s, tok, uid, now=1500))
        self.assertFalse(core.verify_init_data(s, tok, 43, now=1500))        # not the owner
        self.assertFalse(core.verify_init_data(s, tok, uid, now=999999))     # stale
        self.assertFalse(core.verify_init_data(s.replace("42", "43"), tok, uid, now=1500))  # tampered
        self.assertFalse(core.verify_init_data("", tok, uid))

    def test_guard_reads_lock_only(self):
        d = tempfile.mkdtemp(); p = os.path.join(d, "taraelog-worker.lock")
        self.assertFalse(core.blog_busy([p])); open(p, "w").close()
        self.assertTrue(core.blog_busy([p])); self.assertTrue(os.path.exists(p))

if __name__ == "__main__":
    unittest.main()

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

    def test_guard_reads_lock_only(self):
        d = tempfile.mkdtemp(); p = os.path.join(d, "taraelog-worker.lock")
        self.assertFalse(core.blog_busy([p])); open(p, "w").close()
        self.assertTrue(core.blog_busy([p])); self.assertTrue(os.path.exists(p))

if __name__ == "__main__":
    unittest.main()

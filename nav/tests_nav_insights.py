# nav/tests_nav_insights.py
"""目录架构体检师 + 寻花周报后端测试（2026-12-31）。"""
from datetime import timedelta
from unittest import mock

from django.test import TestCase
from django.urls import reverse
from django.utils import timezone

from .insights import build_directory_audit, build_weekly_report
from .models import NavAiCallLog, NavCategory, NavSite


def _site(name, url, category='工具', subcat='', **kw):
    return NavSite.objects.create(name=name, url=url, category=category, subcat=subcat, **kw)


class DirectoryAuditTests(TestCase):
    def test_empty_database_report_is_safe(self):
        report = build_directory_audit()
        self.assertEqual(report['summary']['total'], 0)
        self.assertEqual(report['issues'], [])
        self.assertEqual(report['categories'], [])

    def test_fat_category_flagged_with_suggestion(self):
        for i in range(30):
            _site(f'工具{i}', f'https://tool{i}.example.com', category='工具')
        for i in range(5):
            _site(f'其他{i}', f'https://other{i}.example.com', category='其他')
        report = build_directory_audit()
        fat = [x for x in report['issues'] if x['kind'] == 'fat_category']
        self.assertEqual(len(fat), 1)
        self.assertIn('工具', fat[0]['title'])
        self.assertEqual(fat[0]['count'], 30)
        self.assertEqual(report['summary']['fat_categories'], 1)
        self.assertIn('子类分布', fat[0]['detail'])

    def test_single_category_and_similar_categories(self):
        _site('甲', 'https://a.example.com', category='设计')
        _site('乙', 'https://b.example.com', category='AI')
        _site('丙', 'https://c.example.com', category='AI工具')
        _site('丁', 'https://d.example.com', category='生活')
        report = build_directory_audit()
        kinds = {x['kind'] for x in report['issues']}
        self.assertIn('single_category', kinds)
        similar = [x for x in report['issues'] if x['kind'] == 'similar_categories'][0]
        pair = similar['pairs'][0]
        self.assertEqual({pair['a'], pair['b']}, {'AI', 'AI工具'})

    def test_single_subcategory_only_when_category_is_big_enough(self):
        for i in range(7):
            _site(f'常{i}', f'https://ok{i}.example.com', category='大分类', subcat='常用')
        _site('孤', 'https://lonely.example.com', category='大分类', subcat='单站子类')
        _site('小库甲', 'https://s1.example.com', category='小库', subcat='单独')
        _site('小库乙', 'https://s2.example.com', category='小库', subcat='其他')
        report = build_directory_audit()
        orphan = [x for x in report['issues'] if x['kind'] == 'single_subcategory']
        self.assertEqual(len(orphan), 1)
        self.assertEqual(orphan[0]['count'], 1)
        self.assertEqual(orphan[0]['groups'][0], {'category': '大分类', 'subcat': '单站子类'})

    def test_similar_subcategories_within_same_category(self):
        for i in range(5):
            _site(f'设{i}', f'https://d{i}.example.com', category='设计', subcat='设计素材')
        for i in range(4):
            _site(f'素{i}', f'https://s{i}.example.com', category='设计', subcat='素材')
        report = build_directory_audit()
        similar = [x for x in report['issues'] if x['kind'] == 'similar_subcategories']
        self.assertEqual(len(similar), 1)
        self.assertEqual(similar[0]['pairs'][0]['category'], '设计')

    def test_duplicate_host_and_dead_and_dormant(self):
        _site('站A', 'https://www.same.example.com/a', category='综合')
        _site('站B', 'https://same.example.com/b', category='其他')
        _site('死链', 'https://dead.example.com', category='综合',
              last_check_ok=False, last_check_note='HTTP 404')
        old = _site('沉睡', 'https://old.example.com', category='综合')
        NavSite.objects.filter(pk=old.pk).update(created_at=timezone.now() - timedelta(days=40))
        report = build_directory_audit()
        by_kind = {x['kind']: x for x in report['issues']}
        self.assertEqual(by_kind['duplicate_host']['count'], 1)
        self.assertEqual(by_kind['duplicate_host']['groups'][0]['host'], 'same.example.com')
        self.assertEqual(by_kind['dead_links']['count'], 1)
        self.assertEqual(by_kind['dormant_sites']['count'], 1)
        self.assertEqual(report['issues'][0]['kind'], 'dead_links')  # high 排最前
        self.assertEqual(report['summary']['dead_links'], 1)
        self.assertEqual(report['summary']['dormant'], 1)

    def test_empty_explicit_category_reported(self):
        NavCategory.objects.create(name='空分类X')
        _site('唯一', 'https://only.example.com', category='非空')
        report = build_directory_audit()
        empty = [x for x in report['issues'] if x['kind'] == 'empty_categories']
        self.assertEqual(len(empty), 1)
        self.assertIn('空分类X', empty[0]['names'])

    def test_archived_sites_are_excluded_from_audit(self):
        _site('休眠站', 'https://arch.example.com', category='综合', archived_at=timezone.now())
        report = build_directory_audit()
        self.assertEqual(report['summary']['total'], 0)
        self.assertEqual(report['summary']['archived'], 1)


class WeeklyReportTests(TestCase):
    def test_weekly_report_counts_window(self):
        now = timezone.now()
        fresh = _site('新站', 'https://fresh.example.com', category='工具')
        NavSite.objects.filter(pk=fresh.pk).update(created_at=now - timedelta(days=1))
        clicked = _site('活跃', 'https://hot.example.com', category='工具',
                        usage_score=5.5, click_count=12, last_click_at=now - timedelta(days=2))
        old_clicked = _site('很久没点', 'https://cold.example.com', category='其他',
                            usage_score=2.0, click_count=3, last_click_at=now - timedelta(days=40))
        checked = _site('刚体检', 'https://checked.example.com', category='其他',
                        click_count=1, last_click_at=now - timedelta(days=3),
                        last_check_at=now - timedelta(days=1), last_check_ok=False)
        NavSite.objects.filter(pk__in=[clicked.pk, old_clicked.pk, checked.pk]).update(
            created_at=now - timedelta(days=40))
        NavAiCallLog.objects.create(task='search', model='m', ok=True, elapsed_ms=1200)
        NavAiCallLog.objects.create(task='pet', model='m', ok=False, elapsed_ms=800)
        old_log = NavAiCallLog.objects.create(task='site', model='m', ok=True, elapsed_ms=100)
        NavAiCallLog.objects.filter(pk=old_log.pk).update(created_at=now - timedelta(days=10))

        report = build_weekly_report(days=7, now=now)
        stats = report['stats']
        self.assertEqual(report['days'], 7)
        self.assertEqual(stats['added'], 1)
        self.assertEqual(stats['clicked'], 2)
        self.assertEqual(stats['checked'], 1)
        self.assertEqual(stats['checked_failed'], 1)
        self.assertEqual(stats['dead_total'], 1)
        self.assertEqual(stats['dormant'], 1)   # old_clicked 40 天没点
        self.assertEqual(stats['ai_calls'], 2)
        self.assertEqual(report['ai']['ok'], 1)
        self.assertEqual(report['ai']['failed'], 1)
        self.assertEqual(report['ai']['avg_elapsed_ms'], 1000)
        self.assertEqual(report['clicked_top'][0]['name'], '活跃')
        self.assertEqual(report['top_used'][0]['name'], '活跃')
        self.assertEqual(report['added'][0]['name'], '新站')
        self.assertIn('新增 1 站', report['headline'])
        self.assertIn('AI 调用 2 次', report['headline'])
        self.assertEqual(report['categories'][0]['count'], 2)
        self.assertEqual({c['name'] for c in report['categories']}, {'工具', '其他'})

    def test_days_are_clamped_and_quiet_week_message(self):
        report = build_weekly_report(days=999)
        self.assertEqual(report['days'], 90)
        report2 = build_weekly_report(days=0)
        self.assertEqual(report2['days'], 1)
        self.assertIn('比较安静', report2['headline'])


class InsightsApiTests(TestCase):
    def test_audit_and_weekly_endpoints(self):
        _site('测试站', 'https://t.example.com', category='工具')
        r = self.client.get(reverse('api_nav_directory_audit'))
        self.assertEqual(r.status_code, 200)
        data = r.json()
        self.assertEqual(data['status'], 'ok')
        self.assertEqual(data['report']['summary']['total'], 1)

        r2 = self.client.get(reverse('api_nav_weekly_report') + '?days=14')
        self.assertEqual(r2.status_code, 200)
        report = r2.json()['report']
        self.assertEqual(report['days'], 14)
        self.assertIn('headline', report)

    def test_method_not_allowed(self):
        self.assertEqual(self.client.post(reverse('api_nav_directory_audit')).status_code, 405)
        self.assertEqual(self.client.post(reverse('api_nav_weekly_report')).status_code, 405)

    def test_owner_guard_with_token(self):
        with mock.patch.dict('os.environ', {'NAV_WRITE_TOKEN': 'secret-token'}):
            r = self.client.get(reverse('api_nav_directory_audit'))
        self.assertEqual(r.status_code, 403)
        self.assertEqual(r.json().get('code'), 'owner_only')

"""智能集合规则纯函数 + API 测试（2026-12-31）。"""

import json
import os
from datetime import timedelta
from unittest import mock

from django.test import TestCase
from django.urls import reverse
from django.utils import timezone

from . import smart_rules
from .models import NavSite, NavSmartCollection


def _site_dict(**over):
    base = {'name': '', 'url': '', 'category': '', 'subcat': '', 'description': '',
            'tags': [], 'click_count': 0, 'check_failed': False,
            'archived_at': None, 'created_at': None}
    base.update(over)
    return base


class SmartRulesValidateTests(TestCase):
    """validate_rules 白名单：非法规则抛 ValueError。"""

    def test_valid_rules(self):
        smart_rules.validate_rules({'match': 'all', 'conditions': [
            {'field': 'name', 'op': 'contains', 'value': '站'}]})

    def test_not_dict(self):
        with self.assertRaises(ValueError):
            smart_rules.validate_rules(['not', 'a-dict'])

    def test_bad_match(self):
        with self.assertRaises(ValueError):
            smart_rules.validate_rules({'match': 'maybe', 'conditions': []})

    def test_conditions_not_list(self):
        with self.assertRaises(ValueError):
            smart_rules.validate_rules({'match': 'all', 'conditions': {}})

    def test_bad_field(self):
        with self.assertRaises(ValueError):
            smart_rules.validate_rules({'conditions': [
                {'field': 'is_admin', 'op': 'eq', 'value': 1}]})

    def test_bad_op(self):
        with self.assertRaises(ValueError):
            smart_rules.validate_rules({'conditions': [
                {'field': 'name', 'op': 'eval', 'value': 'x'}]})

    def test_gte_requires_number(self):
        with self.assertRaises(ValueError):
            smart_rules.validate_rules({'conditions': [
                {'field': 'clicks', 'op': 'gte', 'value': '很多'}]})

    def test_in_requires_list(self):
        with self.assertRaises(ValueError):
            smart_rules.validate_rules({'conditions': [
                {'field': 'category', 'op': 'in', 'value': '工具'}]})


class SmartRulesEvaluateTests(TestCase):
    """evaluate_rule / filter_sites 各操作符命中语义。"""

    def test_all_mode_requires_every_condition(self):
        rules = {'match': 'all', 'conditions': [
            {'field': 'category', 'op': 'eq', 'value': '工具'},
            {'field': 'name', 'op': 'contains', 'value': '知乎'}]}
        self.assertTrue(smart_rules.evaluate_rule(
            _site_dict(category='工具', name='知乎专栏'), rules))
        self.assertFalse(smart_rules.evaluate_rule(
            _site_dict(category='开发', name='知乎专栏'), rules))

    def test_any_mode(self):
        rules = {'match': 'any', 'conditions': [
            {'field': 'category', 'op': 'eq', 'value': '工具'},
            {'field': 'category', 'op': 'eq', 'value': '开发'}]}
        self.assertTrue(smart_rules.evaluate_rule(_site_dict(category='开发'), rules))
        self.assertFalse(smart_rules.evaluate_rule(_site_dict(category='其它'), rules))

    def test_contains_and_not_contains(self):
        rules = {'conditions': [
            {'field': 'description', 'op': 'contains', 'value': '问答'}]}
        self.assertTrue(smart_rules.evaluate_rule(
            _site_dict(description='问答社区'), rules))
        rules = {'conditions': [
            {'field': 'description', 'op': 'not_contains', 'value': '广告'}]}
        self.assertTrue(smart_rules.evaluate_rule(_site_dict(description='干净简介'), rules))

    def test_numeric_gte_lte(self):
        rules = {'conditions': [{'field': 'clicks', 'op': 'gte', 'value': 10}]}
        self.assertTrue(smart_rules.evaluate_rule(_site_dict(click_count=12), rules))
        self.assertFalse(smart_rules.evaluate_rule(_site_dict(click_count=3), rules))
        rules = {'conditions': [{'field': 'clicks', 'op': 'lte', 'value': 10}]}
        self.assertTrue(smart_rules.evaluate_rule(_site_dict(click_count=3), rules))

    def test_tag_condition(self):
        rules = {'conditions': [{'field': 'tag', 'op': 'eq', 'value': '常用'}]}
        self.assertTrue(smart_rules.evaluate_rule(
            _site_dict(tags=['常用', '问答']), rules))
        self.assertFalse(smart_rules.evaluate_rule(_site_dict(tags=['其它']), rules))
        rules = {'conditions': [{'field': 'tag', 'op': 'ne', 'value': '常用'}]}
        self.assertTrue(smart_rules.evaluate_rule(_site_dict(tags=['其它']), rules))

    def test_archived_and_check_failed(self):
        rules = {'conditions': [{'field': 'archived', 'op': 'eq', 'value': True}]}
        self.assertTrue(smart_rules.evaluate_rule(
            _site_dict(archived_at=timezone.now()), rules))
        rules = {'conditions': [{'field': 'check_failed', 'op': 'eq', 'value': True}]}
        self.assertTrue(smart_rules.evaluate_rule(_site_dict(check_failed=True), rules))
        self.assertFalse(smart_rules.evaluate_rule(_site_dict(), rules))

    def test_created_days(self):
        created = timezone.now() - timedelta(days=10)
        rules = {'conditions': [{'field': 'created_days', 'op': 'gte', 'value': 5}]}
        self.assertTrue(smart_rules.evaluate_rule(_site_dict(created_at=created), rules))
        rules = {'conditions': [{'field': 'created_days', 'op': 'lte', 'value': 5}]}
        self.assertFalse(smart_rules.evaluate_rule(_site_dict(created_at=created), rules))

    def test_in_op(self):
        rules = {'conditions': [
            {'field': 'category', 'op': 'in', 'value': ['工具', '开发']}]}
        self.assertTrue(smart_rules.evaluate_rule(_site_dict(category='开发'), rules))
        self.assertFalse(smart_rules.evaluate_rule(_site_dict(category='其它'), rules))

    def test_filter_sites(self):
        sites = [_site_dict(name='甲', category='工具'),
                 _site_dict(name='乙', category='开发')]
        rules = {'conditions': [{'field': 'category', 'op': 'eq', 'value': '工具'}]}
        self.assertEqual(['甲'], [s['name'] for s in smart_rules.filter_sites(sites, rules)])


class NavCollectionsApiTests(TestCase):
    """集合 CRUD + 预览 + 匹配数（2026-12-31）。"""

    def setUp(self):
        NavSite.objects.create(name='知乎', url='https://zh.example', category='工具',
                               description='问答社区', tags=['常用'])
        NavSite.objects.create(name='GitHub', url='https://gh.example', category='开发',
                               tags=['代码'])

    def _create(self, payload):
        return self.client.post(reverse('api_nav_collections'), data=json.dumps(payload),
                                content_type='application/json')

    def test_create_and_list_with_match_count(self):
        rules = {'match': 'all', 'conditions': [
            {'field': 'category', 'op': 'eq', 'value': '工具'}]}
        resp = self._create({'name': '工具集', 'rules': rules})
        self.assertEqual(201, resp.status_code)
        self.assertEqual(1, resp.json()['collection']['match_count'])

        resp = self.client.get(reverse('api_nav_collections'))
        self.assertEqual(200, resp.status_code)
        cols = resp.json()['collections']
        self.assertEqual(1, len(cols))
        self.assertEqual('工具集', cols[0]['name'])
        self.assertEqual(1, cols[0]['match_count'])

    def test_preview_returns_matched_sites(self):
        rules = {'conditions': [{'field': 'tag', 'op': 'eq', 'value': '代码'}]}
        resp = self.client.post(reverse('api_nav_collection_preview'),
                                data=json.dumps({'rules': rules}),
                                content_type='application/json')
        self.assertEqual(200, resp.status_code)
        self.assertEqual(1, resp.json()['total'])
        self.assertEqual('https://gh.example', resp.json()['sites'][0]['url'])

    def test_collection_sites_endpoint(self):
        col = NavSmartCollection.objects.create(
            name='开发集', rules={'conditions': [
                {'field': 'category', 'op': 'eq', 'value': '开发'}]})
        resp = self.client.get(reverse('api_nav_collection_sites', args=[col.id]))
        self.assertEqual(200, resp.status_code)
        self.assertEqual(1, resp.json()['total'])

    def test_patch_update_collection(self):
        col = NavSmartCollection.objects.create(name='旧名', rules={'conditions': []})
        resp = self.client.patch(reverse('api_nav_collection_detail', args=[col.id]),
                                 data=json.dumps({'name': '新名', 'icon': 'star'}),
                                 content_type='application/json')
        self.assertEqual(200, resp.status_code)
        col.refresh_from_db()
        self.assertEqual('新名', col.name)
        self.assertEqual('star', col.icon)

    def test_delete_collection(self):
        col = NavSmartCollection.objects.create(name='待删', rules={'conditions': []})
        resp = self.client.delete(reverse('api_nav_collection_detail', args=[col.id]))
        self.assertEqual(200, resp.status_code)
        self.assertFalse(NavSmartCollection.objects.filter(id=col.id).exists())

    def test_detail_not_found(self):
        self.assertEqual(404, self.client.get(
            reverse('api_nav_collection_detail', args=[999999])).status_code)
        self.assertEqual(404, self.client.get(
            reverse('api_nav_collection_sites', args=[999999])).status_code)

    def test_invalid_rules_rejected_400(self):
        resp = self._create({'name': '坏规则', 'rules': {'conditions': [
            {'field': 'nope', 'op': 'eq', 'value': 1}]}})
        self.assertEqual(400, resp.status_code)
        resp = self.client.post(reverse('api_nav_collection_preview'),
                                data=json.dumps({'rules': {'conditions': 'x'}}),
                                content_type='application/json')
        self.assertEqual(400, resp.status_code)

    def test_create_missing_name_rejected(self):
        resp = self._create({'rules': {'conditions': []}})
        self.assertEqual(400, resp.status_code)


class NavCollectionsOwnerOnlyTests(TestCase):
    TOKEN = 'col-secret'

    def setUp(self):
        self._env = mock.patch.dict(os.environ, {'NAV_WRITE_TOKEN': self.TOKEN})
        self._env.start()
        self.addCleanup(self._env.stop)

    def test_list_requires_owner(self):
        self.assertEqual(403, self.client.get(reverse('api_nav_collections')).status_code)

    def test_create_requires_token(self):
        resp = self.client.post(reverse('api_nav_collections'), data='{}',
                                content_type='application/json')
        self.assertEqual(403, resp.status_code)

    def test_bearer_token_allows(self):
        resp = self.client.post(reverse('api_nav_collections'),
                                data=json.dumps({'name': 'Bearer 集', 'rules': {'conditions': []}}),
                                content_type='application/json',
                                HTTP_AUTHORIZATION=f'Bearer {self.TOKEN}')
        self.assertEqual(201, resp.status_code)

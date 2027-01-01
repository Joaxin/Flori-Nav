# nav/ai_search.py
"""站内混合检索（2026-12-31）：关键词 + 拼音 + 可选 Embedding 向量余弦。

设计目标：
- 不再把全库站点（或硬截 400 条）整包塞给模型：本地先算出 Top-K 候选，
  LLM 只对候选做轻量 Rerank 与理由解释（Token 消耗直降一个量级）。
- Embedding 完全可选：未配置 model_embed 或还没建索引时自动退回纯字面/拼音检索，
  上层调用方再决定是否沿用旧的「全库交给 LLM」路径。
- 向量存 NavSiteEmbedding.vector（Float32 二进制），SQLite / Postgres 都能跑，
  不依赖 pgvector；站点文本改动后 source_hash 失配会被识别为过期并增量重算。
"""
import hashlib
import math
import operator
import re
import struct
from urllib.parse import urlparse

import requests

from . import ai as ai_pipeline
from .models import NavAiConfig, NavSite, NavSiteEmbedding

EMBED_BATCH_MAX = 64          # 单次索引接口最多处理多少站
EMBED_REQUEST_BATCH = 16      # 一次 /embeddings 请求带多少条文本
EMBED_TEXT_LIMIT = 1000       # 单条文本进向量的最大字符数
EMBED_TIMEOUT = 20


# ===== Embedding 配置与调用 =====

def embedding_settings(cfg=None):
    """解析 Embedding 槽位：专属地址/Key 优先，留空复用主接口的地址与 Key。"""
    if cfg is None:
        from .ai_key import decrypt_persisted_key
        solo = NavAiConfig.get_solo()
        cfg = {
            'base_url': (solo.base_url or '').strip().rstrip('/'),
            'api_key': decrypt_persisted_key(solo.api_key),
            'embed_base_url': (solo.embed_base_url or '').strip().rstrip('/'),
            'embed_api_key': decrypt_persisted_key(solo.embed_api_key),
            'model_embed': (solo.model_embed or '').strip(),
        }
    base = str(cfg.get('embed_base_url') or cfg.get('base_url') or '').strip().rstrip('/')
    key = str(cfg.get('embed_api_key') or cfg.get('api_key') or '').strip()
    model = str(cfg.get('model_embed') or '').strip()
    return {'base_url': base, 'api_key': key, 'model': model,
            'configured': bool(base and model)}


def embed_texts(texts, cfg=None, timeout=EMBED_TIMEOUT):
    """调 OpenAI 兼容 /embeddings，返回与输入等长的向量列表（list[list[float]]）。

    出错沿用 ai.py 的异常体系（AiNotConfigured / AiRateLimited / AiUpstreamError），
    日志 task 记为 'embed'，排查页能看出是向量接口挂了还是聊天模型挂了。"""
    inputs = [str(t or '')[:EMBED_TEXT_LIMIT] for t in (texts or [])]
    if not inputs:
        return []
    conf = embedding_settings(cfg)
    if not conf['configured']:
        raise ai_pipeline.AiNotConfigured('还没配置 Embedding 模型：到 AI 接口里填「Embedding 模型」即可启用语义检索')
    headers = {'Content-Type': 'application/json'}
    if conf['api_key']:
        headers['Authorization'] = f"Bearer {conf['api_key']}"
    started = ai_pipeline.time.monotonic()
    try:
        resp = requests.post(conf['base_url'] + '/embeddings', headers=headers,
                             json={'model': conf['model'], 'input': inputs}, timeout=timeout)
    except requests.RequestException as exc:
        elapsed = int((ai_pipeline.time.monotonic() - started) * 1000)
        ai_pipeline.log_call('embed', conf['model'], False, elapsed, None, f'连接失败:{exc}')
        raise ai_pipeline.AiUpstreamError(f'Embedding 接口连接失败（模型 {conf["model"]}）:{exc}') from exc
    elapsed = int((ai_pipeline.time.monotonic() - started) * 1000)
    if resp.status_code != 200:
        detail = ai_pipeline.response_error_text(resp) or str(getattr(resp, 'text', '') or '')[:200]
        ai_pipeline.log_call('embed', conf['model'], False, elapsed, resp.status_code, detail[:200])
        message = f'Embedding 接口返回 {resp.status_code}（模型 {conf["model"]}）:{detail[:200]}'
        if resp.status_code == 429:
            raise ai_pipeline.AiRateLimited(message, retry_after=ai_pipeline.retry_after_seconds(resp))
        raise ai_pipeline.AiUpstreamError(message, http_status=resp.status_code)
    try:
        body = resp.json()
        data = body.get('data') if isinstance(body, dict) else None
        if not isinstance(data, list) or len(data) != len(inputs):
            raise ValueError('返回条数与输入不一致')
        ordered = sorted(data, key=lambda d: d.get('index', 0) if isinstance(d, dict) else 0)
        out = []
        for item in ordered:
            vec = item.get('embedding') if isinstance(item, dict) else None
            if not isinstance(vec, list) or not vec:
                raise ValueError('缺少 embedding 数组')
            out.append([float(x) for x in vec])
    except (ValueError, TypeError) as exc:
        ai_pipeline.log_call('embed', conf['model'], False, elapsed, resp.status_code, f'返回格式异常:{exc}')
        raise ai_pipeline.AiUpstreamError(f'Embedding 接口返回格式异常:{exc}') from exc
    ai_pipeline.log_call('embed', conf['model'], True, elapsed, 200, 'ok')
    return out


# ===== 文本、拼音与向量工具（纯函数，便于单测） =====

def _site_get(site, key, default=''):
    if isinstance(site, dict):
        val = site.get(key, default)
    else:
        val = getattr(site, key, default)
    return val if val is not None else default


def _site_tags(site):
    tags = _site_get(site, 'tags', [])
    if isinstance(tags, str):
        try:
            import json
            tags = json.loads(tags)
        except (TypeError, ValueError):
            tags = [tags] if tags.strip() else []
    if not isinstance(tags, list):
        return []
    return [str(t).strip() for t in tags if str(t).strip()]


def site_host(site):
    try:
        return (urlparse(str(_site_get(site, 'url', ''))).hostname or '').lower()
    except Exception:
        return ''


def site_text(site):
    """生成用于向量化/比较的站点文本（名称、分类、标签、简介、域名）。"""
    parts = [
        str(_site_get(site, 'name', '')).strip(),
        site_host(site),
        str(_site_get(site, 'category', '')).strip(),
        str(_site_get(site, 'subcat', '')).strip(),
        ' '.join(_site_tags(site)),
        str(_site_get(site, 'description', '')).strip(),
    ]
    return ' | '.join([p for p in parts if p])[:EMBED_TEXT_LIMIT]


def source_hash(text):
    return hashlib.sha1(str(text or '').encode('utf-8')).hexdigest()[:40]


def pack_vector(vec):
    vals = [float(x) for x in (vec or [])]
    if not vals:
        return b'', 0
    return struct.pack('<%df' % len(vals), *vals), len(vals)


def unpack_vector(blob, dim=0):
    if not blob:
        return []
    try:
        raw = bytes(blob)
    except Exception:
        return []
    if dim and len(raw) != dim * 4:
        return []
    n = dim or (len(raw) // 4)
    if not n or len(raw) != n * 4:
        return []
    try:
        return list(struct.unpack('<%df' % n, raw))
    except struct.error:
        return []


def cosine(a, b):
    if not a or not b or len(a) != len(b):
        return 0.0
    dot = sum(map(operator.mul, a, b))
    na = math.sqrt(sum(map(operator.mul, a, a)))
    nb = math.sqrt(sum(map(operator.mul, b, b)))
    if not na or not nb:
        return 0.0
    return dot / (na * nb)


_PINYIN_CACHE = {}
_INITIAL_CACHE = {}


def _pinyin_variants(text):
    """返回 (全拼无空格, 首字母串)；只用小写 ASCII。pypinyin 缺失时返回空串。"""
    raw = str(text or '').strip()
    if not raw:
        return '', ''
    if raw in _PINYIN_CACHE:
        return _PINYIN_CACHE[raw]
    try:
        from pypinyin import lazy_pinyin, Style
        full = ''.join(lazy_pinyin(raw, style=Style.NORMAL, errors='ignore')).lower()
        full = re.sub(r'[^a-z0-9]', '', full)
        initials = ''.join(lazy_pinyin(raw, style=Style.FIRST_LETTER, errors='ignore')).lower()
        initials = re.sub(r'[^a-z0-9]', '', initials)
    except Exception:
        full, initials = '', ''
    _PINYIN_CACHE[raw] = (full, initials)
    return full, initials


def _term_score(term, site):
    """单个搜索词对站点的最高命中分（0-100）与命中类型。"""
    q = str(term or '').strip().lower()
    if not q:
        return 0, ''
    name = str(_site_get(site, 'name', '')).lower()
    host = site_host(site)
    url = str(_site_get(site, 'url', '')).lower()
    category = str(_site_get(site, 'category', '')).lower()
    subcat = str(_site_get(site, 'subcat', '')).lower()
    tags = [t.lower() for t in _site_tags(site)]
    desc = str(_site_get(site, 'description', '')).lower()
    if q == name:
        return 100, 'name'
    if name.startswith(q):
        return 78, 'name'
    if q in name:
        return 56, 'name'
    ascii_q = bool(re.match(r'^[a-z0-9]+$', q))
    if ascii_q and len(q) >= 2:
        full, initials = _pinyin_variants(_site_get(site, 'name', ''))
        if initials and (q == initials or q in initials):
            return 48, 'pinyin'
        if full and (q == full or q in full):
            return 45, 'pinyin'
    host_core = host[4:] if host.startswith('www.') else host
    if q in host_core or q in url:
        return 36, 'url'
    for tag in tags:
        if q in tag:
            return 28, 'tag'
        if ascii_q and len(q) >= 2:
            tf, ti = _pinyin_variants(tag)
            if (ti and q in ti) or (tf and q in tf):
                return 26, 'tag'
    if q in category or q in subcat:
        return 22, 'category'
    if ascii_q and len(q) >= 2:
        cf, ci = _pinyin_variants(category + subcat)
        if (ci and q in ci) or (cf and q in cf):
            return 20, 'category'
    if q in desc:
        return 14, 'description'
    # 轻量模糊容错：英文/域名 3 个字母以上允许 1 个字母的编辑距离偏差
    if ascii_q and len(q) >= 3:
        for token in re.findall(r'[a-z0-9]+', name + ' ' + host_core):
            if len(token) >= 3 and abs(len(token) - len(q)) <= 1 and _edit_distance_leq1(q, token):
                return 18, 'fuzzy'
    return 0, ''


def _edit_distance_leq1(a, b):
    if a == b:
        return True
    la, lb = len(a), len(b)
    if abs(la - lb) > 1:
        return False
    if la == lb:
        diff = sum(1 for x, y in zip(a, b) if x != y)
        return diff <= 1
    if la > lb:
        a, b = b, a
        la, lb = lb, la
    i = j = 0
    skipped = False
    while i < la and j < lb:
        if a[i] == b[j]:
            i += 1
            j += 1
            continue
        if skipped:
            return False
        skipped = True
        j += 1
    return True


def lexical_score(query, site):
    """返回 (0-1 归一化分, 命中类型)。多词按最弱词平均并略微奖励全命中。"""
    terms = [t for t in re.split(r'\s+', str(query or '').strip().lower()) if t]
    if not terms:
        return 0.0, ''
    scores, kinds = [], []
    for term in terms:
        sc, kind = _term_score(term, site)
        scores.append(sc)
        if kind:
            kinds.append(kind)
    if not scores or min(scores) == 0:
        # 多词里有一个词完全没命中时，不用平均分硬凑（避免「设计 抠图」里只命中设计就排前面）
        avg = (sum(scores) / len(scores)) / 100.0
        return avg * 0.35, (kinds[0] if kinds else '')
    avg = sum(scores) / len(scores) / 100.0
    bonus = 0.08 if len(terms) > 1 else 0.0
    return min(1.0, avg + bonus), kinds[0]


def site_corpus():
    """全库在架站点（不含休眠）的轻量字典列表。"""
    return list(NavSite.objects.filter(archived_at__isnull=True).values(
        'id', 'name', 'url', 'category', 'subcat', 'description', 'tags'))


def lexical_search(query, sites=None, limit=30):
    """全库关键词 + 拼音检索，返回 [{site, score, kind, reason}]（按分降序）。"""
    sites = site_corpus() if sites is None else list(sites)
    out = []
    for s in sites:
        sc, kind = lexical_score(query, s)
        if sc <= 0:
            continue
        reason = {'name': '名称匹配', 'pinyin': '拼音匹配', 'url': '域名匹配',
                  'tag': '标签匹配', 'category': '分类匹配', 'description': '简介匹配',
                  'fuzzy': '近似匹配'}.get(kind, '关键词匹配')
        out.append({'site': s, 'score': sc, 'kind': kind, 'reason': reason})
    out.sort(key=lambda r: (-r['score'], -int(r['site'].get('id') or 0)))
    return out[:max(1, int(limit or 30))]


# ===== 向量索引状态与增量构建 =====

def embedding_coverage(sites=None):
    """统计当前向量索引对在架站点的覆盖：{configured,model,total,indexed,stale,coverage,dim}。"""
    conf = embedding_settings()
    sites = site_corpus() if sites is None else list(sites)
    total = len(sites)
    ids = [s['id'] for s in sites]
    rows = {r.site_id: r for r in NavSiteEmbedding.objects.filter(site_id__in=ids)} if ids else {}
    indexed = stale = dim = 0
    hashes = {s['id']: source_hash(site_text(s)) for s in sites}
    for sid, row in rows.items():
        if conf['model'] and row.model != conf['model']:
            stale += 1
            continue
        if not row.vector or not row.dim or hashes.get(sid) != row.source_hash:
            stale += 1
            continue
        indexed += 1
        dim = dim or row.dim
    return {'configured': conf['configured'], 'model': conf['model'],
            'total': total, 'indexed': indexed, 'stale': stale, 'dim': dim,
            'coverage': (indexed / total) if total else 0.0}


def index_embeddings(limit=EMBED_BATCH_MAX):
    """增量构建/刷新向量索引，单次最多 limit 条。

    优先处理「从未向量化 / 模型变了 / 文本哈希过期」的站点；全部处理完返回 remaining=0。"""
    conf = embedding_settings()
    if not conf['configured']:
        raise ai_pipeline.AiNotConfigured('还没配置 Embedding 模型：到 AI 接口里填「Embedding 模型」即可启用语义检索')
    try:
        limit = max(1, min(int(limit or EMBED_BATCH_MAX), EMBED_BATCH_MAX))
    except (TypeError, ValueError):
        limit = EMBED_BATCH_MAX
    sites = site_corpus()
    total = len(sites)
    ids = [s['id'] for s in sites]
    rows = {r.site_id: r for r in NavSiteEmbedding.objects.filter(site_id__in=ids)} if ids else {}
    pending = []
    for s in sites:
        text = site_text(s)
        h = source_hash(text)
        row = rows.get(s['id'])
        if row and row.model == conf['model'] and row.source_hash == h and row.vector and row.dim:
            continue
        pending.append((s, text, h))
    # 已经在本模型下失效的旧行（模型切换/文本变了）会在处理时覆盖
    todo = pending[:limit]
    indexed = 0
    dim = 0
    for i in range(0, len(todo), EMBED_REQUEST_BATCH):
        chunk = todo[i:i + EMBED_REQUEST_BATCH]
        vecs = embed_texts([t for _, t, _ in chunk], cfg={
            'base_url': conf['base_url'], 'api_key': conf['api_key'],
            'embed_base_url': conf['base_url'], 'embed_api_key': conf['api_key'],
            'model_embed': conf['model']})
        for (site, text, h), vec in zip(chunk, vecs):
            blob, d = pack_vector(vec)
            if not d:
                continue
            NavSiteEmbedding.objects.update_or_create(
                site_id=site['id'],
                defaults={'model': conf['model'], 'dim': d, 'source_hash': h, 'vector': blob})
            indexed += 1
            dim = d
    remain = max(0, len(pending) - len(todo))
    return {'indexed': indexed, 'remaining': remain, 'total': total,
            'model': conf['model'], 'dim': dim or embedding_coverage(sites)['dim']}


def _load_vectors(sites, model):
    """取与当前模型、当前文本哈希都匹配的站点向量 {site_id: [float]}。"""
    ids = [s['id'] for s in sites]
    if not ids or not model:
        return {}
    rows = NavSiteEmbedding.objects.filter(site_id__in=ids, model=model)
    site_by_id = {s['id']: s for s in sites}
    out = {}
    for r in rows:
        site = site_by_id.get(r.site_id)
        if site is None:
            continue
        if r.source_hash != source_hash(site_text(site)):
            continue
        vec = unpack_vector(r.vector, r.dim)
        if vec:
            out[r.site_id] = vec
    return out


def _embed_query(query, cfg=None):
    """给查询词算向量；未配置或接口失败时返回 None（调用方降级到字面检索）。"""
    conf = embedding_settings(cfg)
    if not conf['configured']:
        return None
    try:
        vecs = embed_texts([query], cfg=cfg, timeout=min(10, EMBED_TIMEOUT))
    except ai_pipeline.AiNotConfigured:
        return None
    except Exception:
        return None
    return vecs[0] if vecs else None


def hybrid_search_local(query, limit=30, sites=None, use_embedding=True):
    """本地混合检索：关键词/拼音分 + 可选向量余弦，返回带分数的候选列表。

    返回 {'results': [...], 'used_embedding': bool, 'total': int}；向量接口失败会静默降级，
    不让「语义检索挂了」把整个站内找站拖死。"""
    query = str(query or '').strip()
    sites = site_corpus() if sites is None else list(sites)
    limit = max(1, int(limit or 30))
    lex_rows = lexical_search(query, sites, limit=max(limit * 3, 60))
    lex_map = {r['site']['id']: r for r in lex_rows}
    by_id = {s['id']: s for s in sites}
    vec_map = {}
    used_embedding = False
    if use_embedding and query:
        conf = embedding_settings()
        if conf['configured']:
            qvec = _embed_query(query)
            if qvec:
                stored = _load_vectors(sites, conf['model'])
                # 每条站点向量维度必须与查询一致
                for sid, vec in stored.items():
                    if len(vec) == len(qvec):
                        vec_map[sid] = cosine(qvec, vec)
                used_embedding = bool(vec_map)
    candidate_ids = set(lex_map) | set(vec_map)
    results = []
    for sid in candidate_ids:
        site = by_id.get(sid)
        if not site:
            continue
        lex = lex_map[sid]['score'] if sid in lex_map else 0.0
        cos = vec_map.get(sid, 0.0)
        cos_pos = max(0.0, min(1.0, cos))
        if used_embedding:
            # 语义为主、字面加权：向量命中且无字面命中也能被捞出；有字面命中更稳
            score = 0.62 * cos_pos + 0.38 * lex
        else:
            score = lex
        if score <= 0:
            continue
        if cos_pos >= 0.45 and (cos_pos * 0.62 >= lex * 0.38 or lex <= 0):
            kind = 'semantic'
            reason = '语义相近'
        else:
            kind = lex_map[sid]['kind'] if sid in lex_map else 'semantic'
            reason = lex_map[sid]['reason'] if sid in lex_map else ('语义相近' if cos_pos > 0 else '关键词匹配')
        results.append({'site': site, 'score': round(score, 4), 'lexical': round(lex, 4),
                        'cosine': round(cos, 4), 'kind': kind, 'reason': reason})
    # 纯语义命中即使余弦为负(罕见)也不收；按融合分排序，分相同按常用度稍后由上层稳定排序
    results.sort(key=lambda r: (-r['score'], -int(r['site'].get('id') or 0)))
    return {'results': results[:limit], 'used_embedding': used_embedding,
            'total': len(sites)}

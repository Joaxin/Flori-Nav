# -*- coding: utf-8 -*-
"""桌宠天气源(2026-11-18):中国气象局 weather.cma.cn 为主,Open-Meteo 兜底。

为什么换源:原先浏览器直连 api.open-meteo.com,国内实测(2026-11-18 嘉兴出口)
首包 8.38s 直接 ReadTimeout,第二次才 1.81s —— 偶发失败时桌宠只能干说
「天气服务打不开」。同一时刻中国气象局 /api/now 返回 0.18s,而且是官方数据。

三个实测结论(别再踩):
- weather.cma.cn 的 HTTPS 证书链现已完整(2026-12-20 复测 /api/station、/api/now、
  /api/weather/view 均 200),全站统一走 https,不再保留明文 http。
- /api/now 的 ?name= / ?lat=&lon= 参数**不生效**(无论传什么,都按出口 IP 返回当地站点,
  实测北京/广州/伦敦坐标全都回嘉兴 58452)。要按城市取天气,必须先自己查站点表。
- 站点表 /api/station 一次给 2440 条(带经纬度/adcode,290KB/0.32s),本地按最近距离
  或同名匹配即可,不需要再维护一套城市码表。

对外函数(供 views_nav_pet / 测试调用):
- weather() / weather_cached()        实况(+ 七日 days / 预警 alarms),10 分钟缓存 + stale-if-error;
- forecast() / forecast_cached()      七日 + 未来 24 小时 + 日出日落(Open-Meteo;国内挂了退 CMA days + 本地 sun_times);
- sun_times()                         本地日照公式(不依赖网络);
- cma_place() / ip_location()         地名解析 / 出口 IP 定位。
weather_cached / forecast_cached / api brief 都支持 fresh=True(手动刷新):跳过缓存重取,
同一坐标 15 秒冷却锁防刷。任何失败返回 None,调用方决定是回落还是报错,这里不抛异常、不弹错。
"""
import math
import time
from datetime import datetime, timedelta

import requests
from django.core.cache import cache

from .views_nav_base import _NAV_META_UA, logger

_CMA_BASE = 'https://weather.cma.cn'
_CMA_STATION_URL = _CMA_BASE + '/api/station'
_CMA_HEADERS = {'User-Agent': _NAV_META_UA, 'Referer': _CMA_BASE + '/'}
_CMA_TIMEOUT = 3                  # 实况/预报各一次,3 秒足够(实测 0.18s)
_STATION_CACHE_KEY = 'nav_pet_cma_stations_v1'
_STATION_DOWN_KEY = _STATION_CACHE_KEY + ':down'
_STATION_TTL = 7 * 24 * 3600
_WX_CACHE_TTL = 600               # 实况 10 分钟:再短就浪费站点配额,再长会显示过时温度
_WX_STALE_TTL = 12 * 3600         # 旧快照留 12 小时:上游挂了顶上去并标 stale(2026-12-18)
_FORECAST_CACHE_TTL = 1800        # 七日 + 逐小时 + 日出日落:按需加载,30 分钟缓存(2026-12-18 P2)
_FORECAST_STALE_TTL = 12 * 3600

_OM_URL = 'https://api.open-meteo.com/v1/forecast'
_OM_TIMEOUT = 3                   # 2 次尝试最多约 6s,给降级兜底和 serverless 超时留足余量
_OM_TRIES = 2                     # 实测第一次容易超时,第二次通常 2 秒内回来

# WMO 天气码 → 中文(仅 Open-Meteo 兜底要;CMA 直接给 dayText/nightText)
_WMO_TEXT = {
    0: '晴', 1: '基本晴', 2: '局部多云', 3: '阴', 45: '雾', 48: '雾凇',
    51: '毛毛雨', 53: '毛毛雨', 55: '浓毛毛雨', 56: '冻毛毛雨', 57: '浓冻毛毛雨',
    61: '小雨', 63: '中雨', 65: '大雨', 66: '冻雨', 67: '冻雨',
    71: '小雪', 73: '中雪', 75: '大雪', 77: '雪粒', 80: '阵雨', 81: '阵雨',
    82: '强阵雨', 85: '阵雪', 86: '阵雪', 95: '雷暴', 96: '雷暴冰雹', 99: '雷暴冰雹',
}


def _round(value):
    """四舍五入成整数。Python 的 round() 是银行家舍入(0.5→0),气温上会差一度。"""
    try:
        return int(math.floor(float(value) + 0.5))
    except (TypeError, ValueError):
        return None


def _dist_km(lat1, lon1, lat2, lon2):
    """球面距离(km)。站点选最近用,取 0.1° 精度够。"""
    dlat = math.radians(float(lat2) - float(lat1))
    dlon = math.radians(float(lon2) - float(lon1))
    a = (math.sin(dlat / 2) ** 2
         + math.cos(math.radians(float(lat1))) * math.cos(math.radians(float(lat2))
         ) * math.sin(dlon / 2) ** 2)
    return 6371.0 * 2 * math.asin(min(1.0, math.sqrt(a)))


def _strip_suffix(name):
    """去掉行政后缀再比:朝阳/朝阳市/朝阳区 视为同一个名字。"""
    return str(name or '').strip().rstrip('市县区旗盟')


def in_china(lat, lon):
    """粗判是否在国内(含港澳)。海外城市直接走 Open-Meteo,不要拿国内站点硬套。

    南界放到 15°:三沙(16.83,112.33)原先被排除,海南用户选三沙会白等一次境外超时。
    """
    try:
        return 15.0 <= float(lat) <= 53.6 and 73.0 <= float(lon) <= 135.2
    except (TypeError, ValueError):
        return False


def _cma_data(path, params=None, timeout=_CMA_TIMEOUT):
    """取 weather.cma.cn 的 data 段。任何失败(超时/非 JSON/code!=0)一律 None。"""
    try:
        r = requests.get(_CMA_BASE + path, params=params or {}, timeout=timeout,
                         headers=_CMA_HEADERS)
        if r.status_code != 200:
            return None
        body = r.json()
        if not isinstance(body, dict) or body.get('code') != 0:
            return None
        return body.get('data')
    except Exception as exc:   # 网络/解析/证书任何毛病都当没有:天气取不到不该让请求 500
        logger.debug('中国气象局接口不可用 %s:%s', path, exc)
        return None


def station_index():
    """全国站点表(2440 条),本地缓存 7 天。失败返回 [] —— 调用方据此回落 Open-Meteo。"""
    cached = cache.get(_STATION_CACHE_KEY)
    if cached:
        return cached
    # 站点表挂了的时候别每次都再等 8 秒:10 分钟内直接认输,走境外兜底。
    # (否则一次网络抖动会让之后每个页签的首次问天气都卡满 8 秒)
    if cache.get(_STATION_DOWN_KEY):
        return []
    data = _cma_data('/api/station', timeout=8)
    rows = []
    for s in (data or []):
        if not isinstance(s, dict) or not s.get('stationid'):
            continue
        try:
            rows.append({'id': str(s['stationid']), 'name': str(s.get('name') or ''),
                         'lat': float(s['lat']), 'lon': float(s['lon']),
                         'level': s.get('level'), 'location': str(s.get('location') or '')})
        except (KeyError, TypeError, ValueError):
            continue
    if rows:
        cache.set(_STATION_CACHE_KEY, rows, _STATION_TTL)
    else:
        cache.set(_STATION_DOWN_KEY, 1, 600)
    return rows


def pick_station(lat, lon, name='', stations=None, max_km=60):
    """按坐标找最近站点;有同名站优先同名,没有就退到 60km 内的最近站。

    同名优先:避免「朝阳」被并到隔壁(北京朝阳区 54433 / 辽宁朝阳市 54324)。
    近站兜底:气象局站点表里 70 来个城市根本没有同名站 —— 上海只有「徐家汇」、
    重庆只有「沙坪坝」、佛山只有「南海」、惠州只有「惠阳」…… 城市表用的是市政府
    坐标,离这些站几公里到十几公里,拿它们代表本市是准的;超过 60km 才认输回落
    境外源(新疆兵团市最远 53km,刚好在内)。
    """
    rows = stations if stations is not None else station_index()
    if not rows:
        return None
    try:
        nearest = min(rows, key=lambda s: _dist_km(lat, lon, s['lat'], s['lon'])) \
            if lat is not None and lon is not None else None
        near_km = _dist_km(lat, lon, nearest['lat'], nearest['lon']) if nearest else None
    except (KeyError, TypeError, ValueError):
        nearest, near_km = None, None
    if name:
        key = _strip_suffix(name)
        same = [s for s in rows if _strip_suffix(s.get('name')) == key]
        if same:
            if lat is None or lon is None:
                # 没坐标时按级别挑(地级市优先于区县),不按经度乱排
                return sorted(same, key=lambda s: (s.get('level') if isinstance(s.get('level'), int) else 9))[0]
            try:
                return min(same, key=lambda s: _dist_km(lat, lon, s['lat'], s['lon']))
            except (KeyError, TypeError, ValueError):
                return None
        # 没有同名站:只有离得够近才敢用,否则返回 None 让上层回落
        return nearest if (nearest and near_km is not None and near_km <= max_km) else None
    if lat is None or lon is None:
        return None
    return nearest


def _region_of(station):
    """站点 location 形如「浙江,嘉兴」/「北京,北京」,取前一段当省/直辖市。"""
    parts = [p.strip() for p in str(station.get('location') or '').split(',') if p.strip()]
    return parts[0] if len(parts) > 1 else ''


def _now_ok(payload):
    """实况是否可信:9999=缺测(湖州 K5454 常年这么回),时间太久=停更。

    气象局把一批不再维护的自动站留在表里,不筛掉就会显示「9999°C」。
    """
    if not isinstance(payload, dict):
        return False
    now = payload.get('now')
    if not isinstance(now, dict):
        return False
    t = now.get('temperature')
    if not isinstance(t, (int, float)) or float(t) in (9999.0,) or not -60.0 <= float(t) <= 60.0:
        return False
    upd = str(payload.get('lastUpdate') or '')
    if upd:
        try:
            dt = datetime.strptime(upd, '%Y/%m/%d %H:%M')
        except ValueError:
            return True
        # weather.cma.cn 的 lastUpdate 是北京时间;服务器时区可能是 UTC,统一按东八区比较
        cma_now = datetime.utcnow() + timedelta(hours=8)
        if (cma_now - dt).total_seconds() > 3 * 86400:
            return False
    return True


def station_alternatives(lat, lon, name='', stations=None, exclude=(), max_km=60, limit=4):
    """备选站:同名站之外,60km 内按距离排;只在首选站缺测/停更时才用。

    只读已经缓存过的站点表,不再触发网络 —— 首个站点都不可信时再拉 290KB
    站点表等于双重等待,不如直接认输回落。
    """
    rows = stations if stations is not None else (cache.get(_STATION_CACHE_KEY) or [])
    if not rows or lat is None or lon is None:
        return []
    skip = set(str(x) for x in exclude)
    scored = []
    for s in rows:
        if str(s.get('id')) in skip:
            continue
        try:
            d = _dist_km(lat, lon, s['lat'], s['lon'])
        except (KeyError, TypeError, ValueError):
            continue
        if d <= max_km:
            scored.append((d, s))
    out = []
    for _, s in sorted(scored, key=lambda x: x[0]):
        if str(s.get('id')) in skip or s in out:
            continue
        out.append(s)
        if len(out) >= limit:
            break
    return out


def _cma_days(daily):
    """中国气象局 view.daily(7 天整周) → 统一的 days 列表(2026-12-18)。

    view 本来就整包拉下来,只是以前只取了 daily[0]/daily[1];扩成七天不增加任何请求。
    官方这段没有降水概率(rain 恒 None),date 是 '2026/12/18' 统一成 '2026-12-18';
    code 是气象局原始 dayCode/nightCode(与 Open-Meteo 的 WMO 码表不同,前端画图标须按 source 分支)。
    """
    out = []
    for d in daily or []:
        if not isinstance(d, dict):
            continue
        out.append({
            'date': str(d.get('date') or '').replace('/', '-'),
            'text': str(d.get('dayText') or ''),
            'nightText': str(d.get('nightText') or ''),
            'code': d.get('dayCode'),
            'nightCode': d.get('nightCode'),
            'tmax': _round(d.get('high')),
            'tmin': _round(d.get('low')),
            'rain': None,      # 官方接口这段不带降水概率
        })
    return out


_ALARM_SEV = (('红', 'red', 4), ('橙', 'orange', 3), ('黄', 'yellow', 2), ('蓝', 'blue', 1))
_ALARM_RANK = {'red': 4, 'orange': 3, 'yellow': 2, 'blue': 1}


def _cma_alarms(alarm):
    """中国气象局 view.alarm → [{id, title, type, level, severity, effective}](2026-12-18 P3)。

    实测条目(乌鲁木齐 2026-12-17):
    {"id","title","signaltype","signallevel","effective","eventType","severity","type"}。
    severity 缺了就从 signallevel 中文里认(红/橙/黄/蓝);按严重程度降序,最多留 6 条;
    没有标题的坏条目直接跳过 —— 预警条宁可少一条,也不能在卡片上画一条空红杠。
    """
    out = []
    for a in alarm or []:
        if not isinstance(a, dict):
            continue
        title = str(a.get('title') or '').strip()
        if not title:
            continue
        sev = str(a.get('severity') or '').strip().lower()
        if sev not in _ALARM_RANK:
            lv = str(a.get('signallevel') or '')
            sev = next((en for zh, en, _ in _ALARM_SEV if zh in lv), '')
        out.append({
            'id': str(a.get('id') or '')[:80],
            'title': title[:120],
            'type': str(a.get('signaltype') or '')[:16],
            'level': str(a.get('signallevel') or '')[:12],
            'severity': sev,
            'effective': str(a.get('effective') or '')[:16],
        })
    out.sort(key=lambda x: -_ALARM_RANK.get(x['severity'], 0))
    return out[:6]


def cma_weather(lat, lon, name=''):
    """中国气象局实况 + 明日预报 + 七日预报(days) + 气象预警(alarms)。取不到返回 None。"""
    if not in_china(lat, lon):
        return None
    st = pick_station(lat, lon, name)
    if not st:
        return None
    payload = _cma_data('/api/now/%s' % st['id'])
    if not _now_ok(payload):
        # 首选站是缺测/停更的死站(湖州 K5454 就是):顺延到 60km 内的有效站
        for alt in station_alternatives(lat, lon, name, exclude={st['id']}):
            payload = _cma_data('/api/now/%s' % alt['id'])
            if _now_ok(payload):
                st = alt
                break
    if not _now_ok(payload):
        return None
    now = payload.get('now')
    view = _cma_data('/api/weather/view', {'stationid': st['id']}) or {}
    daily = view.get('daily') if isinstance(view, dict) else None
    daily = daily if isinstance(daily, list) else []
    today = daily[0] if daily and isinstance(daily[0], dict) else {}
    days = _cma_days(daily)
    # 天气文字:CMA 的 now 段不带天象,用当天预报补;按观测小时选白天/夜间那一段
    hour = 12
    last = str(view.get('lastUpdate') or '')
    try:
        hour = int(last.split(' ')[-1].split(':')[0])
    except (IndexError, ValueError):
        hour = 12
    text = (today.get('dayText') if 6 <= hour < 18 else (today.get('nightText') or today.get('dayText'))) or ''
    wind_speed = now.get('windSpeed')
    wind_kmh = _round(float(wind_speed) * 3.6) if isinstance(wind_speed, (int, float)) else None
    out = {
        'source': 'cma',
        'station': st['id'],
        'place': (str(name).strip() if name else '') or st.get('name') or '',
        'region': _region_of(st),
        'temp': _round(now.get('temperature')),
        'feels': _round(now.get('feelst')),
        'text': text,
        'humidity': _round(now.get('humidity')),
        'windKmh': wind_kmh,
        'windScale': str(now.get('windScale') or ''),
        'obs': last.split(' ')[-1][:5] if last else '',
        'tomorrow': None,
        'days': days,
        'alarms': _cma_alarms(view.get('alarm') if isinstance(view, dict) else None),
    }
    if len(days) > 1:
        t = days[1]
        out['tomorrow'] = {
            'date': t['date'],
            'text': t['text'],
            'tmax': t['tmax'],
            'tmin': t['tmin'],
            'rain': None,      # 官方接口这段不带降水概率,前端按缺省处理
            'uv': None,
        }
    return out


def _om_json(params, timeout=_OM_TIMEOUT):
    for i in range(_OM_TRIES):
        try:
            r = requests.get(_OM_URL, params=params, timeout=timeout,
                             headers={'User-Agent': _NAV_META_UA})
            if r.status_code == 200:
                return r.json()
        except (requests.RequestException, ValueError) as exc:
            logger.debug('Open-Meteo 第 %d 次失败:%s', i + 1, exc)
    return None


def _om_days(daily):
    """Open-Meteo daily 数组 → 与 _cma_days 同形的 days 列表。

    2026-12-18:forecast_days 从 2 提到 7,同一个请求带回整周(不新增请求);
    这里 code 是 WMO 码(和气象局 dayCode 不是同一张表)。
    """
    out = []
    times = daily.get('time') or []
    for i, date in enumerate(times):
        try:
            tmax, tmin = daily['temperature_2m_max'][i], daily['temperature_2m_min'][i]
        except (KeyError, IndexError, TypeError):
            continue
        if not isinstance(tmax, (int, float)) or not isinstance(tmin, (int, float)):
            continue
        rain = daily.get('precipitation_probability_max') or []
        rain = rain[i] if i < len(rain) else None
        code = daily.get('weather_code') or []
        code = code[i] if i < len(code) else None
        out.append({
            'date': str(date or ''),
            'text': _WMO_TEXT.get(code, ''),
            'nightText': '',
            'code': code,
            'nightCode': None,
            'tmax': _round(tmax),
            'tmin': _round(tmin),
            'rain': int(rain) if isinstance(rain, (int, float)) else None,
        })
    return out


def open_meteo_weather(lat, lon):
    """Open-Meteo 兜底(海外城市 / 国内站点表取不到时)。取不到返回 None。"""
    data = _om_json({
        'latitude': lat, 'longitude': lon, 'timezone': 'auto', 'forecast_days': 7,
        'cell_selection': 'land',      # 沿海城市取陆地格点,温度更贴真实
        'current': ('temperature_2m,relative_humidity_2m,apparent_temperature,'
                    'weather_code,wind_speed_10m'),
        'daily': ('weather_code,temperature_2m_max,temperature_2m_min,'
                  'precipitation_probability_max,uv_index_max'),
    })
    if not isinstance(data, dict):
        return None
    cur = data.get('current') or {}
    if not isinstance(cur.get('temperature_2m'), (int, float)):
        return None
    code = cur.get('weather_code')
    out = {
        'source': 'open-meteo',
        'station': '',
        'place': '',
        'region': '',
        'temp': _round(cur.get('temperature_2m')),
        'feels': _round(cur.get('apparent_temperature')),
        'text': _WMO_TEXT.get(code, '未知天象'),
        'humidity': _round(cur.get('relative_humidity_2m')),
        'windKmh': _round(cur.get('wind_speed_10m')),
        'windScale': '',
        'obs': str(cur.get('time') or '')[11:16],
        'tomorrow': None,
        'alarms': [],      # Open-Meteo 没有气象预警,统一空列表让前端不用判 key
    }
    daily = data.get('daily') or {}
    days = _om_days(daily)
    out['days'] = days
    if len(days) > 1:
        t = days[1]
        uv = daily.get('uv_index_max') or []
        uv = uv[1] if len(uv) > 1 else None
        out['tomorrow'] = {
            'date': t['date'], 'text': t['text'], 'code': t['code'],
            'tmax': t['tmax'], 'tmin': t['tmin'], 'rain': t['rain'],
            'uv': round(float(uv), 1) if isinstance(uv, (int, float)) else None,
        }
    return out


def weather(lat, lon, name=''):
    """取天气:国内优先中国气象局,失败或海外走 Open-Meteo。都没有返回 None。

    成功时统一补 fetched_at(unix 秒):前端和 weather_cached 判断数据年龄用。
    """
    wx = None
    if in_china(lat, lon):
        wx = cma_weather(lat, lon, name)
    if not wx:
        wx = open_meteo_weather(lat, lon)
    if wx:
        wx['fetched_at'] = int(time.time())
    return wx


def _wx_key(lat, lon, name=''):
    """天气缓存键(0.01° 精度,带城市显示名)。

    brief 端点想复用实况那一次的结果,就必须传和实况相同的 name,
    否则键不同(尾段空字符串)会重复打一次上游(2026-12-18 修)。
    """
    import hashlib
    name_hash = hashlib.sha1(str(name or '').strip()[:32].encode('utf-8')).hexdigest()[:12]
    return 'nav_pet_wx_v1:%.2f:%.2f:%s' % (float(lat), float(lon), name_hash)


_FRESH_COOLDOWN = 15              # fresh=1 手动刷新的冷却(秒):公网接口,别让人拿它当上游放大器


def weather_cached(lat, lon, name='', ttl=_WX_CACHE_TTL, fresh=False, cached_only=False):
    """带 10 分钟缓存的 weather()。同一对坐标的多个页签/多次点播只打一次上游。

    失败语义(2026-12-18,stale-if-error):上游取不到时,12 小时内的旧快照
    先顶上并标 stale=True;不写回新鲜缓存(下次仍会重试),没有旧快照才返回 None。

    fresh=True(2026-12-18 P6 手动刷新):跳过新鲜缓存重打一次上游;同一坐标 15 秒内
    只放行一次(冷却锁 key+':freshlock'),冷却期内按普通缓存读,防止被刷接口。
    刷新失败照样落回 12 小时旧快照(页面不至于变空)。
    cached_only=True(P4 加速):只读现有缓存/旧快照,绝不发上游请求。用于预报降级路径 ——
    OM 两次超时后若再等 CMA 站点表(8s)+实况,整个请求会超过 serverless 上限/前端 16s 预算。
    """
    try:
        key = _wx_key(lat, lon, name)
    except (TypeError, ValueError):
        return None
    if cached_only:
        cached = cache.get(key)
        if cached is not None:
            return cached
        old = cache.get(key + ':stale')
        if old is not None:
            out = dict(old)
            out['stale'] = True
            return out
        return None
    if fresh:
        lock = key + ':freshlock'
        if not cache.get(lock):
            cache.set(lock, 1, _FRESH_COOLDOWN)
            cache.set(key + ':refreshing', 1, 15)
            try:
                wx = weather(lat, lon, name)
                if wx:
                    cache.set(key, wx, ttl)
                    cache.set(key + ':stale', wx, _WX_STALE_TTL)
                    return wx
                old = cache.get(key + ':stale')
                if old is not None:
                    out = dict(old)
                    out['stale'] = True
                    return out
                return None
            finally:
                cache.delete(key + ':refreshing')
        # 冷却窗口内又有人要求 fresh:可能是同一轮刷新里并发的 brief/forecast 先到了。
        # 若实况刷新正在进行,等它写完新缓存(最多 3 秒),别把旧值当新值读走并缓存 30 分钟。
        requested_at = int(time.time())
        waited_refresh = False
        if cache.get(key + ':refreshing'):
            waited_refresh = True
            for _ in range(30):
                time.sleep(0.1)
                if not cache.get(key + ':refreshing'):
                    break
        cached = cache.get(key)
        if cached is not None:
            if waited_refresh:
                fetched = cached.get('fetched_at') if isinstance(cached, dict) else None
                if isinstance(fetched, (int, float)) and fetched < requested_at:
                    # 等到的刷新失败了(缓存还是等待前那份旧数据):按 stale 返回,调用方不写长缓存
                    old = cache.get(key + ':stale') or cached
                    out = dict(old)
                    out['stale'] = True
                    return out
            return cached
        old = cache.get(key + ':stale')
        if old is not None:
            out = dict(old)
            out['stale'] = True
            return out
        return None
    cached = cache.get(key)
    if cached is not None:
        return cached
    wx = weather(lat, lon, name)
    if wx:
        cache.set(key, wx, ttl)
        cache.set(key + ':stale', wx, _WX_STALE_TTL)
        return wx
    old = cache.get(key + ':stale')
    if old is not None:
        out = dict(old)
        out['stale'] = True
        return out
    return None


def _hhmm(value):
    """'2026-12-18T06:48' → '06:48';没有 T 或长度不够返回 ''。"""
    s = str(value or '')
    return s[11:16] if 'T' in s and len(s) >= 16 else ''


def _om_hourly(hourly):
    """Open-Meteo hourly 数组 → [{time:'HH:MM', temp, code, text, rain, isDay, windKmh}]。

    timezone=auto 时 OM 的 time 已经是当地时区时间,直接截 HH:MM,不在这边换算。
    """
    out = []
    times = hourly.get('time') or []

    def pick(key, i):
        arr = hourly.get(key) or []
        return arr[i] if i < len(arr) else None

    for i, t in enumerate(times):
        temp = pick('temperature_2m', i)
        if not isinstance(temp, (int, float)):
            continue
        code = pick('weather_code', i)
        rain = pick('precipitation_probability', i)
        wind = pick('wind_speed_10m', i)
        is_day = pick('is_day', i)
        out.append({
            'time': str(t or '')[11:16],
            'temp': _round(temp),
            'code': code,
            'text': _WMO_TEXT.get(code, ''),
            'rain': int(rain) if isinstance(rain, (int, float)) and 0 <= rain <= 100 else None,
            'isDay': bool(is_day) if isinstance(is_day, (int, float)) else None,
            'windKmh': _round(wind),
        })
    return out


def forecast_om(lat, lon):
    """七日 + 未来 24 小时 + 今日日出日落(P2,2026-12-18):一次 Open-Meteo 请求。

    参数要点:
    - forecast_hours=24:不写这个 OM 会回整周 168 小时(实测 7.9KB → 2.5KB);
    - cell_selection=land:与实况同口径,沿海取陆地格点;
    - sunrise/sunset 只有 Open-Meteo 有(中国气象局 view.daily 实测不带);
    - forecast_hours 从当前小时起算,hourly[0] 即「现在这一小时」;current 只需三项。
    """
    data = _om_json({
        'latitude': lat, 'longitude': lon, 'timezone': 'auto',
        'forecast_days': 7, 'forecast_hours': 24, 'cell_selection': 'land',
        'current': 'temperature_2m,is_day,weather_code',
        'daily': ('weather_code,temperature_2m_max,temperature_2m_min,'
                  'precipitation_probability_max,sunrise,sunset'),
        'hourly': ('temperature_2m,weather_code,precipitation_probability,'
                   'is_day,wind_speed_10m'),
    })
    if not isinstance(data, dict):
        return None
    daily = data.get('daily') or {}
    days = _om_days(daily)
    if not days:
        return None
    sunrise = daily.get('sunrise') or []
    sunset = daily.get('sunset') or []
    out = {
        'source': 'open-meteo',
        'days': days,
        'hourly': _om_hourly(data.get('hourly') or {}),
        'sunrise': _hhmm(sunrise[0] if sunrise else ''),
        'sunset': _hhmm(sunset[0] if sunset else ''),
        'nextSunrise': _hhmm(sunrise[1] if len(sunrise) > 1 else ''),   # 日落后的倒计时用
        'fetched_at': int(time.time()),
    }
    # 2026-12-18 P18:带上当地时区偏移,前端日出日落页按「此刻」而不是「预报生成时刻」画太阳位置/倒计时
    # (服务端缓存 30 分钟 + 本机再缓存 30 分钟,拿 fc.now.time 当现在最多能偏 1 小时)
    tz = data.get('utc_offset_seconds')
    if isinstance(tz, (int, float)) and not isinstance(tz, bool):
        out['tzOffset'] = int(tz)
    cur = data.get('current') if isinstance(data.get('current'), dict) else {}
    if isinstance(cur.get('temperature_2m'), (int, float)):
        cur_code = cur.get('weather_code')
        is_day = cur.get('is_day')
        out['now'] = {
            'time': _hhmm(cur.get('time')),
            'temp': _round(cur.get('temperature_2m')),
            'code': cur_code,
            'text': _WMO_TEXT.get(cur_code, ''),
            'isDay': bool(is_day) if isinstance(is_day, (int, float)) else None,
        }
    return out


def sun_times(day, lat, lon, tz_hours=8.0):
    """本地推算某天日出/日落(当地 HH:MM,NOAA 简化式,实测嘉兴与 Open-Meteo 差 ≤1 分钟)。

    用途:境外预报源挂掉时给国内城市兜底(2026-12-18 P4),不依赖任何网络;
    内部按东八区算(国内统一 UTC+8,不需要时区库)。极昼/极夜无解或参数坏 → ('', '')。
    """
    try:
        lat = float(lat)
        lon = float(lon)
        if not -89.0 <= lat <= 89.0 or not -180.0 <= lon <= 180.0:
            return '', ''
        g = 2 * math.pi / 365.0 * (day.timetuple().tm_yday - 1)
        eqtime = 229.18 * (0.000075 + 0.001868 * math.cos(g) - 0.032077 * math.sin(g)
                           - 0.014615 * math.cos(2 * g) - 0.040849 * math.sin(2 * g))
        decl = (0.006918 - 0.399912 * math.cos(g) + 0.070257 * math.sin(g)
                - 0.006758 * math.cos(2 * g) + 0.000907 * math.sin(2 * g)
                - 0.002697 * math.cos(3 * g) + 0.00148 * math.sin(3 * g))
        latr = math.radians(lat)
        cosha = (math.cos(math.radians(90.833)) / (math.cos(latr) * math.cos(decl))
                 - math.tan(latr) * math.tan(decl))
        if cosha < -1 or cosha > 1:
            return '', ''
        ha = math.degrees(math.acos(cosha))

        def fmt(minutes):
            m = int(round(minutes)) % 1440
            return '%02d:%02d' % (m // 60, m % 60)

        rise = 720 - 4 * (lon + ha) - eqtime + tz_hours * 60
        setm = 720 - 4 * (lon - ha) - eqtime + tz_hours * 60
        return fmt(rise), fmt(setm)
    except (TypeError, ValueError, OverflowError):
        return '', ''


def _china_today():
    """东八区今天(国内降级预报判断今天是哪天用,不依赖服务器本地时区)。"""
    return (datetime.utcnow() + timedelta(hours=8)).date()


def _merge_days(cma_days, om_days):
    """国内预报合并(2026-12-18 P12):文字 / 高低温 / 夜间文字用气象局官方 days,
    降水概率借 Open-Meteo 的(按日期对齐;官方 view.daily 不带降水概率)。"""
    by_date = {}
    for d in om_days or []:
        if isinstance(d, dict) and d.get('date'):
            by_date[d['date']] = d
    out, seen = [], set()
    for d in cma_days or []:
        if not isinstance(d, dict):
            continue
        o = by_date.get(d.get('date')) or {}
        m = dict(d)
        m['rain'] = o.get('rain')
        out.append(m)
        seen.add(d.get('date'))
    for d in om_days or []:      # 气象局少给的日子(极少数)用 OM 原样补齐,仍封顶 7 天
        if isinstance(d, dict) and d.get('date') and d['date'] not in seen:
            out.append(d)
    return out[:7]


def _with_cma_days(fc, lat, lon, name='', fresh=False):
    """Open-Meteo 预报回来后,国内城市把 days 换成气象局官方 days + OM 降水概率(P12)。

    Open-Meteo 的 daily 没有 nightText(夜间天气),七日行悬浮提示就看不到「小雨转阴」;
    且高低温/天气文字与实况(CMA)可能差 1~2°。气象局数据与实况同源,weather_cached
    通常已被实况那次填好(命中缓存零请求);拿不到 CMA 就原样返回,不耽误预报。
    """
    try:
        wx = weather_cached(lat, lon, name, fresh=fresh)
    except Exception:
        wx = None
    cma = wx.get('days') if isinstance(wx, dict) else None
    if not isinstance(cma, list) or not cma:
        return fc
    out = dict(fc)
    out['days'] = _merge_days(cma, fc.get('days'))
    out['daysSource'] = 'cma'
    if isinstance(wx, dict) and wx.get('stale'):
        out['_cmaStale'] = True
    return out


def forecast(lat, lon, name='', fresh=False):
    """预报总入口(2026-12-18 P4 / P12):优先 Open-Meteo(七日 + 24 小时 + 日出日落一次带回);
    国内城市的 days 再与气象局官方 days 合并(P12,文字/高低温更贴实况,还带回夜间文字)。

    境外源挂掉时(实测国内偶发 8s 超时),国内城市退到「降级预报」:
    七日高低温带用中国气象局的 days(与实况同源),日出日落用本地 sun_times 推;
    逐小时留空(气象局 /api/weather/hourly 实测返回空串,确实没有)。这样卡片三个页签里
    两个照常能看,不会因为一个境外域名抖动整张卡片变空白。
    """
    fc = forecast_om(lat, lon)
    if fc:
        if in_china(lat, lon):
            fc = _with_cma_days(fc, lat, lon, name, fresh=fresh)
        return fc
    if not in_china(lat, lon):
        return None
    # 降级路径只读现有实况缓存,不再同步等 CMA 网络;拿不到 days 时前端用实况快照里的 days 兜底
    wx = weather_cached(lat, lon, name, cached_only=True) or {}
    days = wx.get('days') if isinstance(wx, dict) else None
    days = days if isinstance(days, list) else []
    today = _china_today()
    rise, setm = sun_times(today, lat, lon)
    nrise, _ = sun_times(today + timedelta(days=1), lat, lon)
    if not days and not rise:
        return None
    return {
        'source': 'cma-fallback',
        'days': days,
        'hourly': [],
        'sunrise': rise,
        'sunset': setm,
        'nextSunrise': nrise,
        'tzOffset': 8 * 3600,   # 国内统一东八区,降级时日出日落页也能按此刻算太阳位置(P18)
        'fetched_at': int(time.time()),
    }


def _fc_key(lat, lon):
    return 'nav_pet_fc_v1:%.2f:%.2f' % (float(lat), float(lon))


def forecast_cached(lat, lon, name='', ttl=_FORECAST_CACHE_TTL, fresh=False):
    """30 分钟缓存的 forecast();上游失败时 12 小时内的旧值顶上并标 stale。

    降级预报(cma-fallback,无逐小时)只缓存 5 分钟:境外源一恢复就尽快换回完整预报。
    fresh=True(P6 手动刷新):跳过缓存重取,同样带 15 秒冷却锁(与实况各算各的,互不占锁)。
    """
    try:
        key = _fc_key(lat, lon)
    except (TypeError, ValueError):
        return None
    if fresh and not cache.get(key + ':freshlock'):
        cache.set(key + ':freshlock', 1, _FRESH_COOLDOWN)
    else:
        cached = cache.get(key)
        if cached is not None:
            return cached
    fc = forecast(lat, lon, name, fresh=fresh)
    if fc:
        stale_cma = bool(fc.pop('_cmaStale', False))
        ttl_eff = 300 if (fc.get('source') == 'cma-fallback' or stale_cma) else ttl
        cache.set(key, fc, ttl_eff)
        cache.set(key + ':stale', fc, _FORECAST_STALE_TTL)
        return fc
    old = cache.get(key + ':stale')
    if old is not None:
        out = dict(old)
        out['stale'] = True
        return out
    return None


_IPWHO_URL = 'https://ipwho.is/'           # 免费 HTTPS,无需 key;ip-api 免费档仅 HTTP 已移除
_IPWHO_TIMEOUT = 3


def _ipwho_location():
    """出口 IP 定位二手兜底(ipwho.is,HTTPS,无需 key)。失败返回 None。"""
    try:
        r = requests.get(_IPWHO_URL,
                         params={'lang': 'zh-CN',
                                 'fields': 'success,country,region,city,latitude,longitude'},
                         timeout=_IPWHO_TIMEOUT, headers={'User-Agent': _NAV_META_UA})
        data = r.json()
    except Exception as exc:   # 网络/限流/非 JSON 一律当没有
        logger.debug('ipwho.is 定位失败:%s', exc)
        return None
    if not isinstance(data, dict) or data.get('success') is not True:
        return None
    try:
        lat, lon = float(data.get('latitude')), float(data.get('longitude'))
    except (TypeError, ValueError):
        return None
    if not (-90 <= lat <= 90 and -180 <= lon <= 180) or (abs(lat) < 1e-6 and abs(lon) < 1e-6):
        return None
    name = str(data.get('city') or '').strip()
    if not name:
        return None
    return {'name': name, 'region': str(data.get('region') or '').strip(),
            'lat': lat, 'lon': lon, 'source': 'ipwho'}


def ip_location():
    """按本机出口 IP 定位,给「还没选过城市」的天气兜底。

    主路用中国气象局 `/api/now` 无参数形态:实测它按出口 IP 返回当地站点,
    data.location 直接带 id/name/path/latitude/longitude(嘉兴出口回「浙江,嘉兴」)。
    这条不需要任何 key,和天气主源是同一家,顺带省掉一次境外请求。
    次路 ipwho.is(HTTPS 免费档);两路都失败返回 None,由调用方让用户手动选城市。
    """
    data = _cma_data('/api/now', timeout=_CMA_TIMEOUT)
    loc = data.get('location') if isinstance(data, dict) else None
    if isinstance(loc, dict):
        try:
            lat, lon = float(loc.get('latitude')), float(loc.get('longitude'))
        except (TypeError, ValueError):
            lat = lon = None
        if lat is not None and -90 <= lat <= 90 and -180 <= lon <= 180 \
                and not (abs(lat) < 1e-6 and abs(lon) < 1e-6):
            path = [p.strip() for p in str(loc.get('path') or '').split(',') if p.strip()]
            return {'name': str(loc.get('name') or '').strip(),
                    'region': path[1] if len(path) > 1 else '',
                    'lat': lat, 'lon': lon, 'source': 'cma-ip'}
    return _ipwho_location()


def cma_place(name):
    """拿站点表当国内地名库:唯一同名 → 直接给经纬度,省掉一次外网地理编码。

    重名(朝阳)不在少数,这里只求「不更差」:多个同名时取 level 小的(地级市优先),
    真正的区县级消歧仍交给原来的 open-meteo/Nominatim 链路 —— 本函数只在它们
    都失败时被调用。
    """
    rows = station_index()
    key = _strip_suffix(name)
    if not rows or not key:
        return None
    same = [s for s in rows if _strip_suffix(s.get('name')) == key]
    if not same:
        return None
    best = sorted(same, key=lambda s: (s.get('level') if isinstance(s.get('level'), int) else 9,
                                       -float(s.get('lat') or 0)))[0]
    return {'name': best.get('name') or name, 'region': _region_of(best),
            'lat': best['lat'], 'lon': best['lon'], 'source': 'cma'}

#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""跨对话记忆检索（只读；不修改任何会话文件）。

用法：
  recall.py                         列出全部会话（带索引编号 Mxx）
  recall.py 关键词                  全文搜索，多个词默认 OR；--all 则必须全含
  recall.py 关键词 --session <ID前缀>  只在指定会话里搜
  recall.py --session <ID前缀>       读某个会话（默认每条截 400 字）
  recall.py --session <ID前缀> --full  读某个会话（每条 4000 字）
  recall.py --event Mxx             显示 INDEX.md 里的 Mxx 条目
  recall.py --unindexed             列出还没写进索引的会话
  recall.py --stats                 数据源与覆盖情况

选项：
  -n N          最多显示 N 条消息（默认 20；0 = 全部）
  --context C   每处命中前后保留 C 个字（默认 70）
  --role R      user | assistant | all（默认 all）
  --since DATE  只算这个日期及之后的会话（YYYY-MM-DD）

搜索范围只含「用户真人消息」与「助手文本回复」；不搜 reasoning 和工具输出。

环境变量：
  DSH_HOME     默认 ~/.dsh

数据来源：$DSH_HOME/sessions/<工作区>/session-*/session.v4.jsonl.zstd
  （用 zstandard 解压；缓存放在 $DSH_HOME/memory/.cache/，按源文件 mtime+size 失效）
"""
import argparse
import datetime
import glob
import hashlib
import json
import os
import re
import sys

try:
    import zstandard
except ImportError:
    sys.exit('缺少 zstandard：pip install zstandard')

def dsh_home():
    """DSH_HOME 环境变量优先，否则 ~/.dsh。"""
    configured = os.environ.get('DSH_HOME', '').strip()
    if configured:
        return os.path.expanduser(configured)
    return os.path.join(os.path.expanduser('~'), '.dsh')


DSH_HOME = dsh_home()
ROOT = os.path.join(DSH_HOME, 'memory')
INDEX = os.path.join(ROOT, 'INDEX.md')
CACHE_DIR = os.path.join(ROOT, '.cache')
SESS_GLOB = os.path.join(DSH_HOME, 'sessions', '*', '*', 'session.v4.jsonl.zstd')


def load_session_file(path):
    """读一个会话，返回 (head, messages, title)。messages 只含 user 真人消息 + assistant 文本。"""
    st = os.stat(path)
    key = hashlib.sha1(path.encode()).hexdigest()[:12]
    cache_file = os.path.join(CACHE_DIR, key + '.json')
    if os.path.exists(cache_file):
        try:
            with open(cache_file, encoding='utf-8') as f:
                c = json.load(f)
            if c.get('mtime') == st.st_mtime and c.get('size') == st.st_size:
                return c['head'], c['messages'], c['title']
        except Exception:
            pass

    with open(path, 'rb') as f:
        raw = zstandard.ZstdDecompressor().stream_reader(f).read().decode('utf-8', 'replace')
    objs = [json.loads(l) for l in raw.splitlines() if l.strip()]
    if not objs or objs[0].get('type') != 'session':
        return None, [], ''
    head, title = objs[0], ''
    msgs = []
    idx = {'user': 0, 'assistant': 0}

    def text_of(content):
        parts = []
        for c in content or []:
            if c.get('type') == 'text' and c.get('text'):
                parts.append(c['text'])
        return '\n'.join(parts).strip()

    for o in objs[1:]:
        t, d = o.get('type'), o.get('data', {})
        if t == 'session/title':
            title = d.get('title', title)
        elif t == 'user/message' and d.get('source', {}).get('kind') == 'user':
            tx = text_of(d.get('content'))
            if tx:
                idx['user'] += 1
                msgs.append({'seq': o.get('seq'), 'role': 'user',
                             'label': 'U%d' % idx['user'], 'text': tx,
                             'time': o.get('time')})
        elif t == 'assistant/message':
            tx = text_of(d.get('message', {}).get('content'))
            if tx:
                idx['assistant'] += 1
                msgs.append({'seq': o.get('seq'), 'role': 'assistant',
                             'label': 'T%d' % idx['assistant'], 'text': tx,
                             'turn': d.get('turn'), 'time': o.get('time')})
        elif t in ('tool/call', 'tool/result'):
            # 工具调用/结果单独存，默认不参与搜索
            pass

    # 工具调用与结果也留下（供 --tools 搜）
    if not os.path.isdir(CACHE_DIR):
        os.makedirs(CACHE_DIR, exist_ok=True)
    try:
        with open(cache_file, 'w', encoding='utf-8') as f:
            json.dump({'mtime': st.st_mtime, 'size': st.st_size,
                       'head': head, 'title': title, 'messages': msgs}, f,
                      ensure_ascii=False)
    except Exception:
        pass
    return head, msgs, title


def load_index_map():
    """从 INDEX.md 提取 session-id -> M 编号。"""
    m = {}
    if not os.path.exists(INDEX):
        return m
    txt = open(INDEX, encoding='utf-8').read()
    # 简单可靠：逐段扫
    parts = re.split(r'(?m)^(###\s+M\d+.*)$', txt)
    for i in range(1, len(parts), 2):
        head, body = parts[i], parts[i + 1] if i + 1 < len(parts) else ''
        mnum = re.match(r'###\s+(M\d+)', head).group(1)
        for sid in re.findall(r'session-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}', head + '\n' + body):
            m[sid] = mnum
    return m


def all_sessions():
    out = []
    for p in sorted(glob.glob(SESS_GLOB)):
        head, msgs, title = load_session_file(p)
        if head is None:
            continue
        out.append({'path': p, 'head': head, 'msgs': msgs, 'title': title,
                    'id': head.get('id', '')})
    return out


def fmt_session(s):
    ts = datetime.datetime.fromtimestamp(s['head'].get('createdAt', 0) / 1000).strftime('%Y-%m-%d')
    nu = sum(1 for m in s['msgs'] if m['role'] == 'user')
    return ts, nu


def cmd_list(sessions, index_map):
    rows = []
    for s in sessions:
        ts, nu = fmt_session(s)
        num = index_map.get(s['id'], '-')
        rows.append((ts, num, s['id'][8:16], s['title'], nu, len(s['msgs']) - nu))
    rows.sort()
    print('会话目录：每次新对话开始时的记忆索引。用 recall.py <关键词> 或 --session <ID前缀> 读原文。')
    for ts, num, short, title, nu, na in rows:
        print(f'{num:>4}  {ts}  {short}  U{nu:<3} T{na:<3} {title}')


def search(sessions, queries, args, index_map):
    hits = []
    selected = None
    if args.session:
        selected = [s for s in sessions if s['id'].startswith(_sid(args.session))]
        sessions = selected or []
    since = args.since
    for s in sessions:
        ts, _ = fmt_session(s)
        if since and ts < since:
            continue
        for m in s['msgs']:
            if args.role != 'all' and m['role'] != args.role:
                continue
            txt = m['text']
            low = txt.lower()
            found = [q for q in queries if q.lower() in low]
            if not found:
                continue
            if args.all and len(found) != len(set(q.lower() for q in queries)):
                continue
            hits.append((s, m, found))

    n = args.n if args.n is not None else 20
    shown = hits if n == 0 else hits[:n]
    print(f'命中 {len(hits)} 条，显示 {len(shown)} 条（会话 {len(set(h[0]["id"] for h in hits))} 个）')
    last_sid = None
    for s, m, found in shown:
        if s['id'] != last_sid:
            last_sid = s['id']
            ts, _ = fmt_session(s)
            num = index_map.get(s['id'], '-')
            print(f'\n■ {num} {ts} {s["title"]}  ({s["id"]}, 前缀 {s["id"][8:16]})')
        body = m['text'].replace('\n', ' ⏎ ')
        ctx = args.context
        # 每个命中词各给出一个片段
        snip = []
        for q in found[:3]:
            p = body.lower().find(q.lower())
            seg = body[max(0, p - ctx): p + len(q) + ctx]
            if seg not in snip:
                snip.append(('…' if p > ctx else '') + seg + ('…' if p + len(q) + ctx < len(body) else ''))
        print(f'  {m["label"]} ({m["role"]}): ' + ' ‖ '.join(snip))
    if n and len(hits) > n:
        print(f'\n……还有 {len(hits) - n} 条。加 -n 0 看全部，或换更准的关键词。')


def _sid(p):
    return p if p.startswith('session-') else 'session-' + p


def cmd_session(sessions, args):
    if not args.session:
        sys.exit('需要 --session <ID前缀>')
    pref = _sid(args.session)
    cand = [s for s in sessions if s['id'].startswith(pref)]
    if not cand:
        sys.exit(f'没有匹配的会话前缀：{args.session}')
    if len(cand) > 1:
        print('前缀命中多个：', ', '.join(c['id'] for c in cand))
    s = cand[0]
    ts, _ = fmt_session(s)
    cap = 4000 if args.full else 400
    print(f'# {s["title"]} | {ts} | {s["id"]} | U{sum(1 for m in s["msgs"] if m["role"]=="user")}')
    print('# 消息标签：U=你，T=我；行尾的 seq 可在原始会话里定位。\n')
    for m in s['msgs']:
        tx = m['text'].strip()
        if not tx:
            continue
        if len(tx) > cap:
            tx = tx[:cap] + f'\n…[截断，全长 {len(tx)} 字；用 --full 可看 4000 字]'
        print(f'## {m["label"]} (seq {m.get("seq")})')
        print(tx)
        print()


def cmd_event(args):
    if not os.path.exists(INDEX):
        sys.exit(f'没找到索引文件：{INDEX}')
    txt = open(INDEX, encoding='utf-8').read()
    m = re.search(r'(?ms)^###\s+' + re.escape(args.event) + r'\b.*?(?=^###\s+M\d+|\Z)', txt)
    if not m:
        sys.exit(f'INDEX.md 里没有 {args.event}')
    print(m.group(0).rstrip())


def cmd_unindexed(sessions, index_map):
    miss = []
    for s in sessions:
        if s['id'] not in index_map and len(s['msgs']) > 0:
            ts, nu = fmt_session(s)
            miss.append((ts, s['id'], s['title'], nu, len(s['msgs']) - nu))
    if not miss:
        print('所有会话都已写进 INDEX.md。')
        return
    print(f'还没写进 INDEX.md 的会话（{len(miss)} 个）：')
    for ts, sid, title, nu, na in sorted(miss):
        print(f'  {ts}  U{nu:<3} T{na:<3} {sid}  {title}')


def cmd_stats(sessions):
    paths = glob.glob(SESS_GLOB)
    print(f'数据源：{SESS_GLOB}')
    print(f'会话文件：{len(paths)} 个，合计 {sum(os.path.getsize(p) for p in paths)/1024/1024:.1f} MB')
    ts = []
    for s in sessions:
        ts.append(datetime.datetime.fromtimestamp(s['head'].get('createdAt', 0) / 1000))
    if ts:
        print(f'时间范围：{min(ts):%Y-%m-%d} → {max(ts):%Y-%m-%d}')
        print(f'消息总数：{sum(len(s["msgs"]) for s in sessions)}（用户 {sum(1 for s in sessions for m in s["msgs"] if m["role"]=="user")}，助手文本 {sum(1 for s in sessions for m in s["msgs"] if m["role"]=="assistant")}）')
    idx = open(INDEX, encoding='utf-8').read() if os.path.exists(INDEX) else ''
    print(f'索引条目：{len(re.findall(r"(?m)^### M\d+", idx))}，索引文件：{INDEX}')
    print(f'缓存目录：{CACHE_DIR}')


def main():
    ap = argparse.ArgumentParser(add_help=True, description='跨对话记忆检索')
    ap.add_argument('queries', nargs='*', help='关键词（可多个）')
    ap.add_argument('-n', type=int, default=None, help='最多显示多少条（默认 20，0=全部）')
    ap.add_argument('--context', type=int, default=70, help='命中上下文长度')
    ap.add_argument('--role', choices=['user', 'assistant', 'all'], default='all')
    ap.add_argument('--all', action='store_true', help='多个关键词必须同时出现')
    ap.add_argument('--session', help='会话 ID 前缀')
    ap.add_argument('--full', action='store_true', help='--session 时每条最多 4000 字')
    ap.add_argument('--event', help='显示 INDEX.md 的某条（如 M01）')
    ap.add_argument('--unindexed', action='store_true')
    ap.add_argument('--stats', action='store_true')
    ap.add_argument('--since')
    ap.add_argument('--list', action='store_true')
    args = ap.parse_args()

    if args.event:
        cmd_event(args); return

    sessions = all_sessions()
    index_map = load_index_map()

    if args.stats:
        cmd_stats(sessions); return
    if args.unindexed:
        cmd_unindexed(sessions, index_map); return
    if args.session and not args.queries:
        cmd_session(sessions, args); return
    if args.list or (not args.queries and not args.session):
        cmd_list(sessions, index_map); return

    search(sessions, args.queries, args, index_map)


if __name__ == '__main__':
    main()

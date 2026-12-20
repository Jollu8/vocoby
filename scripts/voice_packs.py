"""Publish indexed Kokoro packs. Keep synthesis checkpoints outside the site."""
import argparse
from collections import defaultdict
import hashlib
import json
import os
from pathlib import Path
import sys
from generate_audio import ROOT, DEMO, encode, normalize, targets, valid

OUT = ROOT / 'data/audio/en-US'


def digest(data):
    return hashlib.sha256(data).hexdigest()


def write(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix('.part')
    tmp.write_bytes(data)
    tmp.replace(path)


def serialize(value):
    return json.dumps(value, ensure_ascii=False, separators=(',', ':')).encode()


TOPICS = ('phrasal-verbs', 'travel', 'collocations')


def catalog(topics=()):
    words = defaultdict(dict)
    paths = sorted((ROOT / 'data').glob('[abc][12]-*/manifest.json'))
    for path in paths + [ROOT / 'data' / t / 'manifest.json' for t in topics]:
        topic = path.parent.name if path.parent.name in topics else None
        for chunk in json.loads(path.read_text())['chunks']:
            rows = json.loads((path.parent / chunk['path']).read_text())
            for key, text in targets((w['en'], w['ru']) for w in rows):
                words[normalize(text)].setdefault(topic or chunk['level'], []).append(key)
    return words


def preview(voice, clips):
    html = f"""<!doctype html><html lang="ru"><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Vocoby · {voice}</title>
<style>
body{{font:16px system-ui;background:#f4f7fb;color:#142847;max-width:640px;margin:auto;padding:20px}}
article{{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;
background:white;padding:10px 16px;margin:6px 0;border-radius:16px}}
audio{{max-width:100%}} h1{{font-size:25px}}
</style><h1>Vocoby · {voice}</h1><p>Американский английский · {len(clips)} примеров</p>
<script>document.addEventListener('play',e=>{{for(const a of document.querySelectorAll('audio'))
if(a!==e.target)a.pause()}},true)</script>"""
    for text, path in clips:
        url = os.path.relpath(path, ROOT) if path.is_relative_to(ROOT) else path.resolve().as_uri()
        html += f'<article lang="en">{text}<audio controls preload="none" src="{url}"></audio></article>\n'
    write(ROOT / f'preview-{voice}.html', (html + '</html>').encode())


def main():
    parser = argparse.ArgumentParser()
    selection = parser.add_mutually_exclusive_group()
    selection.add_argument('--level', type=str.upper)
    selection.add_argument('--topic', choices=(*TOPICS, 'all'))
    parser.add_argument('--voice', default='af_heart')
    parser.add_argument('--pack-size', type=int, default=80)
    parser.add_argument('--models', type=Path, default=Path(sys.prefix))
    parser.add_argument('--limit', type=int)
    for flag in ['demo', 'resume', 'dry-run']:
        parser.add_argument('--' + flag, action='store_true')
    args = parser.parse_args()
    if args.topic and (args.demo or args.limit):
        parser.error('Для темы нужен полный набор')
    topics = TOPICS if args.topic == 'all' else [args.topic] if args.topic else []
    words = catalog(topics)
    levels = sorted({level for item in words.values() for level in item})
    if args.level and args.level not in levels or args.pack_size < 1 or (args.limit or 1) < 1:
        parser.error('Проверьте уровень и размер выборки')
    if not args.voice.startswith('af_') or not args.voice.isidentifier():
        parser.error('Выберите американский женский голос af_*')
    selected = topics or ([args.level] if args.level else levels)
    demo = dict(targets((w, '') for w in DEMO))
    entries = [normalize(t) for t in demo.values()] if args.demo else list(words)
    entries = [t for t in entries if args.demo or any(k in words[t] for k in selected)][:args.limit]
    if not entries:
        parser.error('Нет записей')
    print(len(entries), 'из', len(words), 'уникальных произношений')
    if args.dry_run:
        return
    root = OUT / 'manifest.json'
    meta = {'levels': {}, 'packs': {}}
    if root.exists():
        previous = json.loads(root.read_text())
        if args.level or topics:
            meta = previous
        elif not args.demo and not args.limit and previous.get('voice') == args.voice:
            # Rebuilding CEFR must not discard independently published topics.
            meta['levels'] = {k: v for k, v in previous['levels'].items() if k in TOPICS}
            meta['packs'] = previous['packs']
    if meta.get('voice', args.voice) != args.voice:
        parser.error('При смене голоса пересоберите все уровни')
    meta.update(voice=args.voice, demo=args.demo or bool(args.limit) or meta.get('demo', False))
    cache = args.models / 'clips-v1' / args.voice
    # Copy matching clips into independently downloadable topic packs.
    library = {}
    if topics:
        for level, item in meta['levels'].items():
            if level in TOPICS:
                continue
            raw = (OUT / item['index']).read_bytes()
            if not item['index'].endswith(digest(raw)[:16] + '.json'):
                raise ValueError(item['index'])
            for key, row in json.loads(raw).items():
                library[level, key] = row
    reused = 0
    model = None
    made = size = 0
    groups = defaultdict(list)
    unique = {}
    examples = []
    for text in entries:
        name = digest(f'v1/{args.voice}/en-US/{text}'.encode())[:24] + '.mp3'
        clip = cache / name
        if topics:
            match = next((library[level, key] for level, aliases in words[text].items()
                          for key in aliases if (level, key) in library), None)
            if match:
                uid, start, length = match
                data = (OUT / (uid + '.bin')).read_bytes()
                if digest(data) != meta['packs'][uid]['sha256']:
                    raise ValueError(uid)
                audio = data[start:start+length]
                if not clip.exists() or clip.read_bytes() != audio:
                    write(clip, audio)
                reused += 1
        source = ROOT / 'data/audio' / name
        if not clip.exists() and source.exists() and valid(source):
            write(clip, source.read_bytes())
        check = clip.with_suffix('.sha256')
        verified = (args.resume and check.exists() and clip.exists()
                    and check.read_text() == digest(clip.read_bytes()))
        if not verified and not valid(clip):
            if model is None:
                from kokoro_onnx import Kokoro
                model = Kokoro(str(args.models/'kokoro-v1.0.onnx'), str(args.models/'voices-v1.0.bin'))
            tmp = clip.with_suffix('.mp3.tmp')
            write(tmp, encode(model, text, args.voice, 'en-US'))
            if not valid(tmp):
                raise ValueError(text)
            tmp.replace(clip)
            made += 1
        if not verified:
            write(check, digest(clip.read_bytes()).encode())
        if args.demo:
            examples.append((text, source if source.exists() and source.read_bytes() == clip.read_bytes() else clip))
        # Different spellings can yield a byte-identical recording.
        _, keys = unique.setdefault(check.read_text(), (clip, defaultdict(list)))
        for level, aliases in (words.get(text) or {'demo': [text]}).items():
            if not topics or level in topics:
                keys[level].extend(aliases)
    for clip, keys in unique.values():
        size += clip.stat().st_size
        groups[tuple(sorted(keys))].append((keys, clip))
    if examples:
        preview(args.voice, examples)
    indexes = defaultdict(dict)
    for owners, rows in groups.items():
        for i in range(0, len(rows), args.pack_size):
            batch = rows[i:i+args.pack_size]
            data = bytearray()
            for keys, clip in batch:
                data.extend(clip.read_bytes())
            version = digest(data)
            uid = '-'.join(owners).lower() + '-' + version[:16]
            path = OUT / (uid + '.bin')
            if not path.exists() or digest(path.read_bytes()) != version:
                write(path, data)
            meta['packs'][uid] = dict(version=version[:16], sha256=version, bytes=len(data), count=len(batch))
            offset = 0
            for keys, clip in batch:
                length = clip.stat().st_size
                for level in owners:
                    if level in selected or level == 'demo':
                        for key in keys[level]:
                            indexes[level][key] = [uid, offset, length]
                offset += length
    for level, index in sorted(indexes.items()):
        ids = list(dict.fromkeys(row[0] for row in index.values()))
        raw = serialize(index)
        filename = level.lower() + '-' + digest(raw)[:16] + '.json'
        write(OUT / filename, raw)
        meta['levels'][level] = dict(index=filename, packs=ids,
                                     count=sum(meta['packs'][k]['count'] for k in ids),
                                     bytes=sum(meta['packs'][k]['bytes'] for k in ids))
    meta['packs'] = {k: meta['packs'][k] for item in meta['levels'].values() for k in item['packs']}
    write(root, serialize(meta))
    print(f"Использовано из уровней {reused}, создано {made}, пакетов {len(meta['packs'])}, выборка {size} Б, прогноз {size*len(words)/len(entries)/2**20:.1f} МиБ")


if __name__ == '__main__':
    main()

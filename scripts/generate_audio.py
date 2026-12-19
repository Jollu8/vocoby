"""Generate static Vocoby clips locally. No model is included in the site."""
import argparse
import hashlib
import json
from pathlib import Path
import subprocess
import sys
import unicodedata

ROOT = Path(__file__).resolve().parents[1]
DEMO = ('apple|beautiful|comfortable|thought|through|though|enough|world|daughter|'
        'environment|responsibility|opportunity|particularly|nevertheless|unfortunately|'
        'schedule|entrepreneur|figure out|take advantage of|as far as I know').split('|')
RULES = json.loads((ROOT / 'scripts/audio_rules.json').read_text())


def normalize(text):
    return ' '.join(unicodedata.normalize('NFKC', text).lower().split())


def dictionary(level):
    for manifest in sorted((ROOT / 'data').rglob('manifest.json')):
        if 'audio' in manifest.parts:
            continue
        for chunk in json.loads(manifest.read_text())['chunks']:
            if level and chunk['level'].lower() != level.lower():
                continue
            for word in json.loads((manifest.parent / chunk['path']).read_text()):
                yield word['en'], word['ru']


def targets(words):
    for en, ru in words:
        key = normalize(en)
        rules = RULES.get(key)
        if rules and '*' not in rules:
            meaning = normalize(ru)
            if meaning not in rules:
                raise ValueError(f'Добавьте значение в audio_rules.json: {en} / {ru}')
            yield key + '|' + meaning, rules[meaning]
        else:
            yield key, rules['*'] if rules else en.strip()


def ffmpeg(data, *args):
    return subprocess.run(['ffmpeg', '-v', 'error', '-xerror', *args],
                          input=data, capture_output=True, check=True).stdout


def valid(path):
    if not path.exists():
        return False
    try:
        pcm = ffmpeg(None, '-i', str(path), '-f', 's16le', '-')
        return len(pcm) > 7200 and any(pcm)
    except subprocess.CalledProcessError:
        return False


def encode(model, text, voice, accent):
    import numpy as np
    samples, sr = model.create(text, voice=voice, lang=accent.lower(), trim=False)
    peak = np.max(np.abs(samples))
    if not np.isfinite(peak) or peak < .001:
        raise ValueError('Нет сигнала')
    edges = np.flatnonzero(abs(samples) > peak * .001)
    samples = samples[max(0, edges[0]-sr//10):edges[-1]+sr//6]
    samples = np.pad(samples * (.76 / peak), (sr//40, sr//20))
    return ffmpeg(samples.astype('<f4').tobytes(), '-f', 'f32le', '-ar', str(sr),
                  '-ac', '1', '-i', '-', '-codec:a', 'libmp3lame', '-b:a', '64k', '-f', 'mp3', '-')


def main():
    parser = argparse.ArgumentParser()
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument('--demo', action='store_true')
    group.add_argument('--level')
    group.add_argument('--all', action='store_true')
    parser.add_argument('--voice', default='af_heart')
    parser.add_argument('--limit', type=int)
    parser.add_argument('--redo', action='append', default=[])
    parser.add_argument('--compare', action='store_true')
    parser.add_argument('--estimate', action='store_true')
    parser.add_argument('--models', type=Path, default=Path(sys.prefix))
    args = parser.parse_args()
    if args.compare and not args.demo or args.limit is not None and args.limit < 1:
        parser.error('Нужны --demo для сравнения и положительный лимит')
    accent = {'a': 'en-US', 'b': 'en-GB'}[args.voice[0]]
    folder = ROOT / ('audio-comparison' if args.compare else 'data/audio')
    folder.mkdir(exist_ok=True)
    index = folder / 'index.json'
    profiles = json.loads(index.read_text()) if index.exists() else {}
    profile = profiles.get(accent, {})
    if not args.compare and profile and profile['voice'] != args.voice:
        parser.error('Для смены голоса переместите data/audio за пределы data')
    clips = profiles.setdefault(args.voice if args.compare else accent,
                                {'voice': args.voice, 'clips': {}})['clips']
    words = [(w, '') for w in DEMO[:5 if args.compare else None]] if args.demo else dictionary(args.level)
    entries = {}
    for key, text in targets(words):
        entries.setdefault(key, text)
    redo = set(map(normalize, args.redo))
    if args.estimate:
        files = list(folder.glob('*.mp3'))
        count = len(set(map(normalize, entries.values())))
        print(count, 'записей;', round(count * sum(f.stat().st_size for f in files)
                                      / max(1, len(files)) / 2**20, 1), 'МиБ по текущей выборке')
        return
    model = None
    made = skipped = errors = 0
    processed = {}
    try:
        for key, text in entries.items():
            if redo and key.split('|')[0] not in redo:
                continue
            identity = f'v1/{args.voice}/{accent}/{normalize(text)}'
            name = hashlib.sha256(identity.encode()).hexdigest()[:24]
            path = folder / (name + '.mp3')
            if name not in processed:
                if args.limit and len(processed) >= args.limit:
                    break
                if not redo and valid(path):
                    skipped += 1
                else:
                    if model is None:
                        from kokoro_onnx import Kokoro
                        model = Kokoro(str(args.models/'kokoro-v1.0.onnx'), str(args.models/'voices-v1.0.bin'))
                        if args.voice not in model.get_voices():
                            parser.error('Голос отсутствует')
                    try:
                        tmp = path.with_suffix('.part')
                        tmp.write_bytes(encode(model, text, args.voice, accent))
                        if not valid(tmp):
                            raise ValueError('Неверный MP3')
                        tmp.replace(path)
                        made += 1
                    except Exception as exc:
                        errors += 1
                        if errors <= 5:
                            print(key, str(exc)[:140], file=sys.stderr)
                        if not valid(path):
                            clips.pop(key, None)
                        continue
                processed[name] = hashlib.sha256(path.read_bytes()).hexdigest()[:12]
            clips[key] = name + '?v=' + processed[name]
    finally:
        temporary = index.with_suffix('.tmp')
        temporary.write_text(json.dumps(profiles, ensure_ascii=False, separators=(',', ':')))
        temporary.replace(index)
    print(f'{args.voice}: создано {made}, пропущено {skipped}, ошибок {errors}')
    return int(bool(errors))


if __name__ == '__main__':
    sys.exit(main())

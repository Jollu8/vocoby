"""Join pinned Open Language Profiles CSVs to Vocoby's WikDict SQLite release."""
import csv
import hashlib
import re
import sqlite3
import sys
import unicodedata
from pathlib import Path

from import_wikdict import SOURCE_SHA256, translations

DATA = Path(__file__).resolve().parents[1] / 'data'
PROFILES = [
    ('CEFR-J 1.5', 'b0dd3c635f1c9a4fdf1490c7e5b7c48e8bbe55b652ad0c9860a95f98e10ae498'),
    ('Octanove 1.0', '18c33a407f2f89f7b8de9671c6d45fe3ea0bce45e7d2d7dcaab48d73e0f7b380'),
]
TARGETS = {'B1': ('b1-user', 800), 'B2': ('b2-user', 1200),
           'C1': ('c1-core', 1500), 'C2': ('c2-core', 1000)}


def rows(path):
    with path.open(encoding='utf-8-sig', newline='') as stream:
        yield from csv.DictReader(stream)


def normalize(text):
    return ' '.join(unicodedata.normalize('NFC', text).lower().replace('’', "'").split())


def main(cefr, octa, db):
    for path, digest in [(cefr, PROFILES[0][1]), (octa, PROFILES[1][1]), (db, SOURCE_SHA256)]:
        if hashlib.sha256(path.read_bytes()).hexdigest() != digest:
            raise ValueError(f'Unexpected release: {path}')
    used = {normalize(r['en']) for name in ('a1-vocabden', 'a2-user', 'b1-user', 'b2-user', 'c1-core')
            for r in rows(DATA / (name + '.csv'))}
    profiles = {}
    for path, (name, _) in zip((cefr, octa), PROFILES):
        for row in rows(path):
            level = row['CEFR']
            if level not in TARGETS:
                continue
            for en in normalize(row['headword']).split('/'):
                en = en.strip()
                if en not in used and re.fullmatch("[a-z]+(?:[ '-][a-z]+)*", en):
                    profiles[en, row['pos']] = min((level, name), profiles.get((en, row['pos']), ('Z', '')))
    candidates = {level: {} for level in TARGETS}
    query = """SELECT written_rep, lexentry, trans_list, score, importance, sense
               FROM translation WHERE is_good = 1"""
    for en, entry, raw, score, importance, sense in sqlite3.connect(db).execute(query):
        parts = (entry or '').split('__')
        pos = parts[1].lower() if len(parts) >= 3 else ''
        if (en, pos) not in profiles or re.search(r'\b(obsolete|archaic|vulgar|derogatory)\b', sense or '', re.I):
            continue
        variants = translations(raw or '')
        if not variants:
            continue
        level, source = profiles[en, pos]
        ru = ', '.join(variants[:3])
        rank = (-(score or 0), -(importance or 0), entry, ru)
        if en not in candidates[level] or rank < candidates[level][en][0]:
            candidates[level][en] = (rank, ru, source, entry)
    for level, (name, target) in TARGETS.items():
        old = 0 if level == 'C2' else sum(1 for _ in rows(DATA / (name + '.csv')))
        pool = candidates[level]
        selected = sorted(pool.keys() - used, key=lambda en: (' ' not in en, *pool[en][0][:2],
                          hashlib.sha256(en.encode()).digest()))[:target-old]
        used.update(selected)
        path = DATA / (name + ('.csv' if level == 'C2' else '.extra.csv'))
        with path.open('w', encoding='utf-8', newline='') as stream:
            out = csv.writer(stream, lineterminator='\n')
            out.writerow(['en', 'ru', 'level', 'source', 'lexentry'])
            for en in sorted(selected):
                _, ru, source, entry = pool[en]
                out.writerow([en, ru, level, source + ' / WikDict', entry])
        print(level, old, '->', old + len(selected))


if __name__ == '__main__':
    main(*map(Path, sys.argv[1:]))

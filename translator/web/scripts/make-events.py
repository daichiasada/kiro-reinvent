#!/usr/bin/env python3
"""Builds web/src/data/events.json from the public re:Invent 2026 event catalog JSON
(catalog-raw.json, collected by web/scripts/collect-catalog.mjs) plus the fixed items
printed on the public agenda page. Only facts are kept (code, title, type, time, room);
session descriptions and speakers are NOT copied. See EVENT_SOURCES.md."""
import json, sys, re
from datetime import datetime, timedelta

raw = json.load(open(sys.argv[1]))
out_path = sys.argv[2]
CATALOG_URL = 'https://registration.awsevents.com/flow/awsevents/reinvent2026/eventcatalog/page/eventcatalog'
AGENDA_URL = 'https://aws.amazon.com/events/reinvent/agenda/'
OFFSET = '-08:00'  # Las Vegas is on Pacific Standard Time (UTC-8) from Nov 1 2026

TYPE = {
    'Keynote': 'keynote', 'Mainstage': 'session', 'Breakout session': 'session', 'Lightning talk': 'session',
    'Code talk': 'session', 'Exam prep': 'session', 'Chalk talk': 'chalk-talk', 'Workshop': 'workshop',
    "Builders' session": 'workshop', 'Bootcamp': 'workshop', 'Lab': 'workshop', 'Gamified learning': 'other',
    'Meetup': 'other', 'Expo': 'expo', 'Featured experience': 'other',
}
VENUE = {'venetian': 'venetian', 'wynn/encore': 'wynn', 'mgm grand': 'mgm', 'caesars forum': 'caesars-forum',
         'caesars palace': 'caesars-palace', 'allegiant stadium': None}

def venue_of(room):
    head = room.split('|')[0].strip()
    m = re.search(r'located in (.+)\)', head)
    key = (m.group(1) if m else head).lower()
    key = {'the venetian': 'venetian', 'wynn': 'wynn/encore'}.get(key, key)
    return VENUE.get(key)

def tidy(room):
    return ' / '.join(p.strip() for p in room.split('|')[:4] if p.strip()) if room else ''

events = []
for it in raw['items']:
    if it['type'] == 'Event service':
        continue
    for t in it.get('times') or []:
        if not t.get('inPersonTime'):
            continue
        start = f"{t['date']}T{t['startTime']}:00{OFFSET}"
        end = f"{t.get('endDate') or t['date']}T{t['endTime']}:00{OFFSET}"
        if end <= start:  # zero-length slots (e.g. Patch'd) cannot be running or stamped
            continue
        room = t.get('room') or ''
        e = {'id': f"{it['code']}@{t['date']}T{t['startTime']}", 'title': it['title'].strip(), 'start': start, 'end': end,
             'type': 'party' if it['code'] == 'ACT066' else TYPE.get(it['type'], 'other'), 'label': it['type'],
             'room': tidy(room), 'source': 'catalog', 'code': it['code']}
        v = venue_of(room)
        if v: e['venueId'] = v
        events.append(e)

def ag(id_, title, date, s, e, venue, room, type_):
    d = {'id': id_, 'title': title, 'start': f'{date}T{s}:00{OFFSET}', 'end': f'{date}T{e}:00{OFFSET}', 'type': type_,
         'label': 'Agenda', 'room': room, 'source': 'agenda'}
    if venue: d['venueId'] = venue
    return d

events += [ag('agenda-showcase@2026-11-29', 'Customer Showcase', '2026-11-29', '11:30', '18:00', 'caesars-forum', 'Caesars Forum', 'expo')]
for d in ['2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03']:
    events.append(ag(f'agenda-showcase@{d}', 'Customer Showcase', d, '08:30', '17:30', 'caesars-forum', 'Caesars Forum', 'expo'))
events += [
    ag('agenda-kickoff@2026-11-29', '日曜キックオフ (Sunday kickoff activities)', '2026-11-29', '10:00', '18:00', None, 'Caesars Forum と The Venetian', 'other'),
    ag('agenda-welcome@2026-11-30', 'Welcome reception in Expo', '2026-11-30', '16:00', '19:00', 'venetian', 'The Venetian (Expo)', 'party'),
    ag('agenda-network@2026-12-01', 'Networking receptions', '2026-12-01', '18:00', '20:00', None, 'Caesars Palace と The Venetian', 'party'),
    ag('agenda-happy@2026-12-02', 'Happy hour in Expo', '2026-12-02', '16:30', '18:00', 'venetian', 'The Venetian (Expo)', 'party'),
    ag('agenda-network@2026-12-02', 'Networking receptions', '2026-12-02', '18:00', '20:00', None, 'Caesars Palace, The Venetian, Wynn | Encore', 'party'),
]
events.sort(key=lambda e: (e['start'], e['title']))
ids = [e['id'] for e in events]
assert len(ids) == len(set(ids)), 'duplicate ids'
json.dump({'retrievedAt': raw['retrievedAt'][:10], 'sources': {'catalog': CATALOG_URL, 'agenda': AGENDA_URL}, 'events': events},
          open(out_path, 'w'), ensure_ascii=False, separators=(',', ':'))
print(len(events), 'events')

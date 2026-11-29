import { describe, it, expect } from 'vitest';
import {
  applySignal,
  collapseSignals,
  liveWeight,
  normalizeTopic,
  parseModelTopics,
  signalsFromReceipts,
  topicFromQuery,
  topInterests,
} from '../src/profile/topics';
import { aboutTopic, alreadyDispatched, dispatchKeys, topicFingerprint } from '../src/pulse/dispatch';

/**
 * The interest profile and the proactive dispatch log — the two halves of
 * "it knows what I'm into, and it does not repeat itself".
 */

const NOW = Date.parse('2026-11-29T12:00:00Z');
const DAY = 86_400_000;

describe('topics', () => {
  it('normalises, and refuses things that are not interests', () => {
    expect(normalizeTopic('  "India Cricket!" ')).toBe('india cricket');
    expect(normalizeTopic('C++')).toBe('c++');
    expect(normalizeTopic('meeting')).toBeNull();
    expect(normalizeTopic('2026')).toBeNull();
    expect(normalizeTopic('a whole sentence that is far too long to be a topic')).toBeNull();
  });

  it('takes the subject out of a search-shaped question', () => {
    expect(topicFromQuery('latest updates on Indian cricket team squad match today please')).toBe('indian cricket');
    expect(topicFromQuery('Formula 1')).toBe('formula 1');
  });
});

describe('weights', () => {
  it('halve every half-life', () => {
    const row = { weight: 8, last_signal_at: new Date(NOW - 21 * DAY).toISOString() };
    expect(liveWeight(row, NOW, 21)).toBeCloseTo(4, 5);
  });

  it('decay the old weight before adding a new signal', () => {
    const old = {
      topic: 'stoicism',
      category: 'topic',
      weight: 4,
      source_signals: { chat: 2 },
      last_signal_at: new Date(NOW - 21 * DAY).toISOString(),
    };
    const next = applySignal(old, { topic: 'stoicism', source: 'library', category: 'book' }, NOW, 21);
    expect(next.weight).toBeCloseTo(2 + 1.5, 3);
    expect(next.source_signals).toEqual({ chat: 2, library: 1 });
    expect(next.category).toBe('book');
    expect(next.last_signal_at).toBe(new Date(NOW).toISOString());
  });

  it('rank recent interest above a stronger but stale one, and drop the faded', () => {
    const rows = [
      { topic: 'old passion', category: 'topic', weight: 10, source_signals: {}, last_signal_at: new Date(NOW - 90 * DAY).toISOString() },
      { topic: 'new thing', category: 'topic', weight: 2, source_signals: {}, last_signal_at: new Date(NOW - DAY).toISOString() },
      { topic: 'gone', category: 'topic', weight: 1, source_signals: {}, last_signal_at: new Date(NOW - 200 * DAY).toISOString() },
    ];
    expect(topInterests(rows, NOW, 21, 5).map((r) => r.topic)).toEqual(['new thing', 'old passion']);
  });
});

describe('signals', () => {
  it('come from successful lookups, not failed ones', () => {
    const signals = signalsFromReceipts([
      { skill: 'news_search', status: 'success', args: { query: 'latest on SpaceX Starship please' } },
      { skill: 'sports_fixtures', status: 'success', args: { team: 'Arsenal', sport: 'Football' } },
      { skill: 'search_media', status: 'success', args: { query: 'Dune', type: 'movie' } },
      { skill: 'web_search', status: 'failed', args: { query: 'quantum computing' } },
      { skill: 'create_task', status: 'success', args: { title: 'buy milk' } },
    ]);
    expect(signals).toEqual([
      { topic: 'spacex starship', category: 'news', source: 'research' },
      { topic: 'arsenal football', category: 'sport', source: 'research' },
      { topic: 'dune', category: 'film', source: 'research' },
    ]);
  });

  it('parse a model answer with prose around it, ignoring junk rows', () => {
    const out = parseModelTopics(
      'Here you go:\n[{"topic":"Rust programming","category":"tech","source":"library","strength":2},' +
        '{"topic":"meeting","source":"calendar"},{"topic":"x","source":"bogus"}]',
    );
    expect(out).toEqual([{ topic: 'rust programming', category: 'tech', source: 'library', strength: 2 }]);
    expect(parseModelTopics('no json here')).toEqual([]);
  });

  it('collapse duplicates within one sweep, keeping the strongest', () => {
    const out = collapseSignals([
      { topic: 'F1', source: 'chat', strength: 0.5 },
      { topic: 'f1 ', source: 'chat', strength: 2 },
      { topic: 'f1', source: 'library' },
    ]);
    expect(out).toHaveLength(2);
    expect(out.find((s) => s.source === 'chat')?.strength).toBe(2);
  });
});

describe('dispatch log', () => {
  const story = { url: 'https://site.com/a?utm_source=x', title: 'A story', topic: 'India Cricket' };

  it('blocks the same story forever and the same topic for 24h', () => {
    const [url, topic] = dispatchKeys(story);
    expect(url.scope).toBe('url');
    expect(topic.fingerprint).toBe(topicFingerprint('india  cricket'));

    const sameStoryLastMonth = [{ ...url, created_at: new Date(NOW - 30 * DAY).toISOString() }];
    expect(alreadyDispatched([url, topic], sameStoryLastMonth, NOW)).toEqual({ blocked: true, reason: 'same_story' });

    const topicThisMorning = [{ ...topic, created_at: new Date(NOW - 3 * 3600_000).toISOString() }];
    expect(alreadyDispatched([url, topic], topicThisMorning, NOW)).toEqual({ blocked: true, reason: 'same_topic_24h' });

    const topicYesterday = [{ ...topic, created_at: new Date(NOW - 25 * 3600_000).toISOString() }];
    expect(alreadyDispatched([url, topic], topicYesterday, NOW)).toEqual({ blocked: false });
  });

  it('matches articles about a profile topic loosely, but not strays', () => {
    expect(aboutTopic({ title: 'How India slipped into deep trouble in Christchurch' }, 'india cricket')).toBe(true);
    expect(aboutTopic({ title: 'Sensex climbs 400 points' }, 'india cricket')).toBe(false);
  });
});

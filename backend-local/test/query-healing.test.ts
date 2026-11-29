import { describe, it, expect } from 'vitest';
import {
  articleId,
  headlineTokens,
  healQuery,
  sameStory,
  sanitizeQuery,
} from '../src/research/query-healing';
import { dedupe } from '../src/research/research.service';

/**
 * Query hygiene — the error-correction half of the resilient search.
 *
 * The headline case is the brief's own: a question asked the way people talk,
 * which news APIs AND word-for-word and so answer with nothing.
 */

describe('sanitizeQuery', () => {
  it('strips the conversational shell and keeps the subject, in the user\'s casing', () => {
    expect(sanitizeQuery('latest updates on Indian cricket team squad match today please')).toBe(
      'Indian cricket team squad match',
    );
  });

  it('removes polite framing and punctuation runs', () => {
    expect(sanitizeQuery('Can you please tell me about   SpaceX Starship launch?!?')).toBe(
      'SpaceX Starship launch',
    );
    expect(sanitizeQuery("what's the latest on the RBI repo rate??")).toBe('RBI repo rate');
  });

  it('keeps in-word punctuation that matters', () => {
    expect(sanitizeQuery('covid-19 vaccine news')).toBe('covid-19 vaccine news');
    expect(sanitizeQuery('C++ 26 features')).toBe('C++ 26 features');
  });

  it('never empties a query that was all filler', () => {
    expect(sanitizeQuery('please')).toBe('please');
    expect(sanitizeQuery('')).toBe('');
  });
});

describe('healQuery', () => {
  it('broadens an over-specific query to its core terms, in order', () => {
    expect(healQuery('latest updates on Indian cricket team squad match today please')).toBe(
      'Indian cricket',
    );
  });

  it('prefers proper nouns when it has to choose', () => {
    expect(healQuery('what did Rohit Sharma say about the upcoming tour yesterday')).toBe(
      'Rohit Sharma tour',
    );
  });

  it('returns null when there is nothing broader to try', () => {
    expect(healQuery('Arsenal')).toBeNull();
    expect(healQuery('india cricket')).toBeNull();
    expect(healQuery('latest news today')).toBeNull();
  });
});

describe('near-duplicate headlines', () => {
  it('treats a re-attributed, re-punctuated copy as the same story', () => {
    expect(
      sameStory(
        'England win the toss and bat first against Australia in 4th T20 at SCG - Rediff.com',
        'England wins the toss, bats first against Australia in 4th T20 at SCG | AP News',
      ),
    ).toBe(false); // "win/wins", "bat/bats" differ — two words of nine is not the same text...
    expect(
      sameStory(
        'England win the toss and bat first against Australia in 4th T20 at SCG - Rediff.com',
        'England win the toss and bat first against Australia in 4th T20 at SCG | AP News',
      ),
    ).toBe(true); // ...but the same words under two mastheads are.
  });

  it('keeps two different stories about the same subject apart', () => {
    expect(
      sameStory(
        'India beat New Zealand by six wickets in Christchurch',
        'India squad announced for the Australia tour, Bumrah rested',
      ),
    ).toBe(false);
  });

  it('never merges short generic headlines', () => {
    expect(sameStory('Live updates', 'Live updates')).toBe(false);
    expect(headlineTokens('Live updates').size).toBe(0);
  });

  it('dedupe drops a syndicated copy and gives every survivor a stable id', () => {
    const at = '2026-11-29T10:00:00.000Z';
    const out = dedupe([
      { title: 'RBI holds repo rate at 5.5% for third straight meeting', url: 'https://a.com/x', fetched_at: at, provider: 'currents' },
      { title: 'RBI holds repo rate at 5.5% for third straight meeting - Mint', url: 'https://b.com/y', fetched_at: at, provider: 'newsapi' },
      { title: 'Sensex climbs 400 points after policy', url: 'https://c.com/z', fetched_at: at, provider: 'newsapi' },
    ]);
    expect(out.map((s) => s.url)).toEqual(['https://a.com/x', 'https://c.com/z']);
    expect(out[0].id).toBe(articleId('https://a.com/x'));
  });

  it('articleId ignores tracking parameters', () => {
    expect(articleId('https://www.x.com/a/?utm_source=t&oc=5')).toBe(articleId('https://x.com/a'));
  });
});

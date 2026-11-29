import { describe, it, expect } from 'vitest';
import { activeFilterCount, toggleOption, type Facet } from './FilterSheet';

const kind: Facet = { id: 'kind', label: 'Kind', mode: 'multi', options: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }] };
const sort: Facet = { id: 'sort', label: 'Sort', mode: 'single', options: [{ id: 'new', label: 'New' }, { id: 'old', label: 'Old' }] };
const defaults = { kind: [], sort: ['new'] };

describe('filter sheet helpers', () => {
  it('multi facets toggle on and off; single facets replace', () => {
    let v = toggleOption(defaults, kind, 'a');
    v = toggleOption(v, kind, 'b');
    expect(v.kind).toEqual(['a', 'b']);
    expect(toggleOption(v, kind, 'a').kind).toEqual(['b']);
    expect(toggleOption(v, sort, 'old').sort).toEqual(['old']);
    expect(toggleOption(v, sort, 'old').kind).toEqual(['a', 'b']);
  });

  it('counts what differs from the defaults — each multi choice, a changed sort as one', () => {
    expect(activeFilterCount(defaults, defaults)).toBe(0);
    expect(activeFilterCount({ kind: ['a', 'b'], sort: ['new'] }, defaults)).toBe(2);
    expect(activeFilterCount({ kind: ['a'], sort: ['old'] }, defaults)).toBe(2);
  });
});

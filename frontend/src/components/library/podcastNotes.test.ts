import { describe,expect,it } from 'vitest';
import { EMPTY_DRAFT,overlayEpisodeNotes,updateEpisodeDraft } from './podcastNotes';
import type { OutboxOp } from '../../lib/outbox';
describe('podcast notes',()=>{
  it('locks the timestamp on first typing, not on focus or save; clears the lock with the text',()=>{
    const a=updateEpisodeDraft(EMPTY_DRAFT,'H',42.3);
    expect(updateEpisodeDraft(a,'Hello',66)).toMatchObject({text:'Hello',at:42});
    const blank=updateEpisodeDraft(a,'',70);
    expect(updateEpisodeDraft(blank,'New',81).at).toBe(81);
  });
  it('overlays stable-id create, edit and delete in order',()=>{
    const base={id:'a',page:10,text:'old',createdAt:'2026-12-24T10:00:00Z'};
    const ops:OutboxOp[]=[
      {id:'o1',kind:'annotation.create',itemId:'p',at:base.createdAt,body:{id:'b',kind:'note',page:50,body:'new'}},
      {id:'o2',kind:'annotation.update',itemId:'p',annotationId:'b',at:base.createdAt,body:{body:'edited'}},
      {id:'o3',kind:'annotation.delete',itemId:'p',annotationId:'a',at:base.createdAt},
    ];
    expect(overlayEpisodeNotes([base],ops)).toEqual([{id:'b',page:50,text:'edited',createdAt:base.createdAt}]);
  });
});

it('keeps the locked source when switching timelines before saving',()=>{
  const captured=updateEpisodeDraft(EMPTY_DRAFT,'important',30,'rss','episode-guid');
  const changed=updateEpisodeDraft(captured,'important moment',50,'youtube','abcdefghijk');
  expect(changed.at).toBe(30);
  expect(changed.source).toBe('rss');
  expect(changed.sourceId).toBe('episode-guid');
});

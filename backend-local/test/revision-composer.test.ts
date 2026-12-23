import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import {
  composeRevisionEssay,
  estimateRevisionTokens,
  revisionContentHash,
  revisionSourceParts,
  revisionWordBudget,
  revisionWordCount,
  REVISION_REQUEST_TOKEN_CAP,
  REVISION_FORMAT_VERSION,
  type RevisionCheckpoint,
  type RevisionModelRequest,
  type RevisionSourceUnit,
} from '../src/assistant/revision-composer';

const source = {
  title: 'Atomic Habits',
  creator: 'James Clear',
  type: 'book' as const,
  position: 58,
};

function successfulModel(calls: RevisionModelRequest[]) {
  return async (request: RevisionModelRequest): Promise<string> => {
    calls.push(request);
    if (request.kind === 'bridge') return 'That small shift opens naturally into the next idea.';
    return [
      '<section>',
      request.index === 0
        ? 'A tiny choice rarely feels like a turning point. On page 12, the source shows why its repeated direction matters.'
        : `The same thread develops through the next source section (${request.index + 1}), with its page references intact.`,
      '\n\n## The idea in motion\n\nThe example from the source gives the principle a concrete shape.',
      '</section>',
      `<continuity>Section ${request.index + 1} established the source's current thread and examples.</continuity>`,
    ].join('');
  };
}

describe('revision note size budget', () => {
  it('maps current reading progress to the requested word ranges', () => {
    expect(revisionWordBudget({ ...source, position: 30 })).toEqual({ min: 150, target: 200, max: 250 });
    expect(revisionWordBudget({ ...source, position: 50 })).toEqual({ min: 150, target: 200, max: 250 });
    expect(revisionWordBudget({ ...source, position: 100 })).toEqual({ min: 400, target: 500, max: 600 });
    expect(revisionWordBudget({ ...source, position: 101 })).toEqual({ min: 600, target: 800, max: 1_000 });
    expect(revisionWordBudget({ ...source, position: 250 })).toEqual({ min: 800, target: 1_000, max: 1_200 });
  });

  it('guides the model with the target but never truncates returned prose', async () => {
    const modelText = Array.from({ length: 270 }, (_, index) => `word${index + 1}`).join(' ');
    const calls: RevisionModelRequest[] = [];
    const result = await composeRevisionEssay({
      source: { ...source, position: 30 },
      fingerprint: 'prompt-only-cap-v3',
      units: [{ label: 'PAGE 30', text: 'A source-backed idea.', priority: 2 }],
      call: async (request) => {
        calls.push(request);
        return `<section>${modelText}</section><continuity>The source idea continues.</continuity>`;
      },
      saveCheckpoint: async () => undefined,
    });

    expect(calls[0].user).toContain('150–250 words');
    expect(revisionWordCount(result.content)).toBe(270);
  });
});

describe('revision essay composer', () => {
  it('writes a short source as one flowing section within the complete 7k request budget', async () => {
    const calls: RevisionModelRequest[] = [];
    const checkpoints: RevisionCheckpoint[] = [];
    const result = await composeRevisionEssay({
      source,
      fingerprint: 'short-v3',
      units: [{ label: 'PAGE 12', text: 'Small repeated choices accumulate into visible change.', priority: 2 }],
      call: successfulModel(calls),
      saveCheckpoint: async (checkpoint) => { checkpoints.push(structuredClone(checkpoint)); },
    });

    expect(result.partCount).toBe(1);
    expect(result.content).toContain('A tiny choice rarely feels like a turning point.');
    expect(result.content).not.toMatch(/^\s*(?:[-*+] |\d+[.)] )/m);
    expect(calls).toHaveLength(1);
    expect(calls[0].system).toContain('simple everyday English');
    expect(calls[0].system).toContain('short sentences and short paragraphs');
    expect(calls[0].system).toContain('Define unfamiliar terms');
    expect(checkpoints.at(-1)?.format).toBe(REVISION_FORMAT_VERSION);
    expect(checkpoints.at(-1)?.next_part).toBe(1);
    expect(result.requestTokenCounts.every((count) => count <= REVISION_REQUEST_TOKEN_CAP)).toBe(true);
  });

  it('keeps a long source in 3+ ordered parts and assembles sections without a lossy final rewrite', async () => {
    const units: RevisionSourceUnit[] = Array.from({ length: 54 }, (_, index) => ({
      label: `PARAGRAPH — page ${index + 1}`,
      text: `Page ${index + 1} develops one source idea through a concrete example. ${'The detail remains connected to the central thread. '.repeat(10)}`,
      priority: 2,
    }));
    expect(estimateRevisionTokens(JSON.stringify(units))).toBeGreaterThan(10_000);
    expect(revisionSourceParts(units).length).toBeGreaterThanOrEqual(3);

    const calls: RevisionModelRequest[] = [];
    const result = await composeRevisionEssay({
      source: { ...source, position: 54 },
      fingerprint: 'long-v3',
      units,
      call: successfulModel(calls),
      saveCheckpoint: async () => undefined,
    });

    const sectionCalls = calls.filter((call) => call.kind === 'section');
    const bridgeCalls = calls.filter((call) => call.kind === 'bridge');
    expect(result.partCount).toBeGreaterThanOrEqual(3);
    expect(sectionCalls).toHaveLength(result.partCount);
    expect(bridgeCalls).toHaveLength(result.partCount - 1);
    expect(bridgeCalls.every((call) => call.system.includes('plain-language'))).toBe(true);
    expect(result.content).toContain('source section (2)');
    expect(result.content).toContain('That small shift opens naturally');
    expect(sectionCalls[0].user).toContain('400–600 words');
    expect(calls.every((call) => call.tokenCount <= REVISION_REQUEST_TOKEN_CAP)).toBe(true);
  });

  it('persists completed parts and resumes only the failed middle part', async () => {
    const units: RevisionSourceUnit[] = Array.from({ length: 40 }, (_, index) => ({
      label: `PAGE ${index + 1}`,
      text: `${'A complete source sentence carries one idea without being cut. '.repeat(14)}End of page ${index + 1}.`,
      priority: 2,
    }));
    expect(revisionSourceParts(units).length).toBeGreaterThanOrEqual(3);

    let stored: RevisionCheckpoint | undefined;
    let failures = 0;
    const firstRunCalls: RevisionModelRequest[] = [];
    await expect(composeRevisionEssay({
      source,
      fingerprint: 'resume-v3',
      units,
      call: async (request) => {
        firstRunCalls.push(request);
        if (request.kind === 'section' && request.index === 1) {
          failures += 1;
          throw new Error('forced provider failure');
        }
        return successfulModel([])(request);
      },
      saveCheckpoint: async (checkpoint) => { stored = structuredClone(checkpoint); },
    })).rejects.toThrow('forced provider failure');

    expect(failures).toBe(2); // validation retry stays on the same failed part
    expect(stored?.next_part).toBe(1);
    expect(stored?.sections).toHaveLength(1);

    const resumedCalls: RevisionModelRequest[] = [];
    const resumed = await composeRevisionEssay({
      source,
      fingerprint: 'resume-v3',
      units,
      checkpoint: stored,
      call: successfulModel(resumedCalls),
      saveCheckpoint: async (checkpoint) => { stored = structuredClone(checkpoint); },
    });
    expect(resumedCalls.some((call) => call.kind === 'section' && call.index === 0)).toBe(false);
    expect(resumedCalls.some((call) => call.kind === 'section' && call.index === 1)).toBe(true);
    expect(resumed.content).toContain('A tiny choice rarely feels like a turning point.');
  });
});

describe('revision persistence read-back', () => {
  it('keeps the old note while staging and reads the complete promoted note back byte-for-byte', () => {
    const db = new DatabaseSync(':memory:');
    db.exec(`
      create table library_revisions (
        user_id text not null,
        library_item_id text not null,
        content text not null default '',
        content_hash text,
        pending_content text,
        pending_content_hash text,
        generation_status text not null,
        unique (user_id, library_item_id)
      )
    `);
    db.prepare(`insert into library_revisions
      (user_id, library_item_id, content, generation_status) values (?, ?, ?, ?)`)
      .run('u1', 'book1', 'Old pointwise note', 'generating');

    const essay = `${'A complete paragraph with Unicode — and page 58 survives.\n\n'.repeat(600)}The end.`;
    const hash = revisionContentHash(essay);
    db.prepare(`update library_revisions set pending_content = ?, pending_content_hash = ?
      where user_id = ? and library_item_id = ?`).run(essay, hash, 'u1', 'book1');

    const staged = db.prepare(`select * from library_revisions where user_id = ? and library_item_id = ?`)
      .get('u1', 'book1') as Record<string, string>;
    expect(staged.content).toBe('Old pointwise note');
    expect(staged.pending_content).toBe(essay);
    expect(revisionContentHash(staged.pending_content)).toBe(staged.pending_content_hash);

    db.prepare(`update library_revisions set content = pending_content, content_hash = pending_content_hash,
      pending_content = null, pending_content_hash = null, generation_status = 'complete'
      where user_id = ? and library_item_id = ?`).run('u1', 'book1');
    const reloaded = db.prepare(`select * from library_revisions where user_id = ? and library_item_id = ?`)
      .get('u1', 'book1') as Record<string, string | null>;
    expect(reloaded.content).toBe(essay);
    expect(reloaded.content?.length).toBe(essay.length);
    expect(reloaded.content_hash).toBe(hash);
    expect(reloaded.pending_content).toBeNull();
    expect(reloaded.generation_status).toBe('complete');

    expect(() => db.prepare(`insert into library_revisions
      (user_id, library_item_id, content, generation_status) values (?, ?, ?, ?)`)
      .run('u1', 'book1', 'duplicate', 'complete')).toThrow();
    db.close();
  });
});

import { describe, it, expect, vi } from 'vitest';

vi.mock('../src/config/env', () => ({
  env: () => ({ GROQ_API_KEY: 'test-key-123456', ASSISTANT_MODEL: 'llama-3.1-8b-instant' }),
}));

import { LlmService, isUnsupportedReasoningEffort } from '../src/llm/llm.service';

/**
 * The habit coach asks for low reasoning effort, but its light model may be a
 * plain instruct model (a Llama) that Groq refuses `reasoning_effort` for.
 * The call must still succeed — dropping the field once, never anything else.
 */

describe('isUnsupportedReasoningEffort', () => {
  it("recognises Groq's refusal", () => {
    expect(
      isUnsupportedReasoningEffort(new Error('400 `reasoning_effort` is not supported with this model')),
    ).toBe(true);
    expect(isUnsupportedReasoningEffort(new Error('429 rate limit exceeded'))).toBe(false);
  });
});

describe('Groq call with reasoning effort', () => {
  const fakeGroq = (create: (body: Record<string, unknown>) => unknown) => {
    const svc = new LlmService();
    (svc as unknown as { client: unknown }).client = { chat: { completions: { create } } };
    return svc;
  };
  const ok = { choices: [{ message: { content: 'Nice run.' } }] };

  it('retries once without reasoning_effort when the model does not reason', async () => {
    const bodies: Record<string, unknown>[] = [];
    const svc = fakeGroq(async (body) => {
      bodies.push(body);
      if ('reasoning_effort' in body) throw new Error('400 `reasoning_effort` is not supported with this model');
      return ok;
    });
    const res = await svc.generate({
      model: 'llama-3.1-8b-instant',
      reasoningEffort: 'low',
      system: 's',
      messages: [{ role: 'user', text: 'hi' }],
    });
    expect(res.text).toBe('Nice run.');
    expect(bodies).toHaveLength(2);
    expect(bodies[1]).not.toHaveProperty('reasoning_effort');
  });

  it('keeps reasoning_effort for a model that accepts it', async () => {
    const bodies: Record<string, unknown>[] = [];
    const svc = fakeGroq(async (body) => {
      bodies.push(body);
      return ok;
    });
    await svc.generate({
      model: 'openai/gpt-oss-120b',
      reasoningEffort: 'low',
      system: 's',
      messages: [{ role: 'user', text: 'hi' }],
    });
    expect(bodies).toHaveLength(1);
    expect(bodies[0].reasoning_effort).toBe('low');
  });
});

import { afterEach, describe, expect, it, vi } from 'vitest';
import { LlmService } from '../src/llm/llm.service';
vi.mock('../src/config/env', () => ({env:()=>({
  ASSISTANT_MODEL:'cohere:primary', COHERE_API_KEY:'fixture', GROQ_API_KEY:'fixture-groq',
  LLM_REQUEST_TIMEOUT_MS:60000,
})}));
afterEach(()=>vi.unstubAllGlobals());
describe('revision-only provider policy', () => {
  it.each([429, 'timeout'])('moves promptly to fallback on %s and records actual usage', async failure => {
    const provider = new LlmService();
    const primary = vi.fn(async () => {
      if (failure === 'timeout') throw new Error('request timed out');
      return new Response(JSON.stringify({error:{message:'rate limit'}}),{status:429});
    });
    vi.stubGlobal('fetch',primary);
    const fallback = vi.fn(async () => ({
      choices:[{message:{content:'Output'},finish_reason:'stop'}],
      usage:{prompt_tokens:100,completion_tokens:20},
    }));
    (provider as unknown as {client:unknown}).client={chat:{completions:{create:fallback}}};
    const attempt = vi.fn();
    const result=await provider.generate({
      model:'cohere:primary', fallbackModels:'groq:fallback', system:'s',
      messages:[{role:'user',text:'fixture'}], maxTokens:1300,
      attemptPolicy:{timeoutMs:20000,maxAttempts:2,onAttempt:attempt},
    });
    expect(result.text).toBe('Output');
    expect(primary).toHaveBeenCalledTimes(1);
    expect(fallback).toHaveBeenCalledTimes(1);
    expect(fallback.mock.calls[0]?.[1]).toEqual({timeout:20000,maxRetries:0});
    expect(attempt.mock.calls[0]?.[0]).toMatchObject({model:'cohere:primary', status:String(failure), retryDelayMs:0});
    expect(attempt.mock.calls[1]?.[0]).toMatchObject({model:'groq:fallback',inputTokens:100,outputTokens:20,status:'stop'});
  });
});

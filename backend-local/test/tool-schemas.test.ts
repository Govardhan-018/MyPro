import { describe, it, expect } from 'vitest';
import { SKILLS } from '../src/skills/definitions';
import { toolSchemaFor } from '../src/skills/skills.service';

/**
 * The JSON Schemas the model is shown for each tool.
 *
 * Moving from zod-to-json-schema (zod 3) to zod 4's built-in converter was
 * verified byte-identical across every skill. These are the properties that
 * made it identical; if a zod upgrade changes the converter's output, this is
 * what notices before the model does.
 */
describe('tool schemas', () => {
  const schemas = SKILLS.map((s) => [s.name, toolSchemaFor(s.schema)] as const);
  const text = (o: unknown) => JSON.stringify(o);

  it('is a closed object for every skill', () => {
    for (const [name, schema] of schemas) {
      expect(schema.type, name).toBe('object');
      expect(schema.additionalProperties, name).toBe(false);
    }
  });

  it('carries no keywords tool APIs choke on', () => {
    for (const [name, schema] of schemas) {
      expect(schema.$schema, name).toBeUndefined();
      expect(text(schema), name).not.toContain('$ref');
      expect(text(schema), name).not.toContain(String(Number.MAX_SAFE_INTEGER));
    }
  });

  it('keeps format without a duplicate regex pattern', () => {
    const create = toolSchemaFor(SKILLS.find((s) => s.name === 'update_event')!.schema);
    const id = (create.properties as Record<string, Record<string, unknown>>).id;
    expect(id.format).toBe('uuid');
    expect(id.pattern).toBeUndefined();
  });

  it('describes optional arguments as optional', () => {
    const news = toolSchemaFor(SKILLS.find((s) => s.name === 'news_search')!.schema);
    expect(news.required ?? []).toEqual([]);
    const media = toolSchemaFor(SKILLS.find((s) => s.name === 'search_media')!.schema);
    expect(Object.keys(media.properties as object)).toContain('query');
  });
});

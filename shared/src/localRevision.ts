/** Immutable device-generated revision versions. Source hashes, not source text,
 * travel with the finished note so a later device can reuse unchanged sections. */
export interface LocalRevisionPart {
  key: string;
  hash: string;
}
export interface LocalRevisionSection {
  parts: LocalRevisionPart[];
  text: string;
}
export interface LocalRevisionInput {
  id: string;
  source_type: 'book' | 'podcast';
  parent_id: string | null;
  model: string;
  model_version: string;
  format_version: number;
  source_fingerprint: string;
  sections: LocalRevisionSection[];
  content: string;
  position: number;
  coverage: 'marks' | 'pages';
  generated_at: string;
}
export interface LocalRevisionRecord extends LocalRevisionInput {
  library_item_id: string;
  created_at: string;
}
/** Never accept a receipt just because its ID matches. PostgreSQL normalizes
 * timestamp formatting and JSON object property order, but arrays are ordered. */
export function matchesLocalRevision(row: LocalRevisionRecord, itemId: string, input: LocalRevisionInput): boolean {
  return row.library_item_id === itemId && row.id === input.id &&
    row.source_type === input.source_type && row.parent_id === input.parent_id &&
    row.model === input.model && row.model_version === input.model_version &&
    row.format_version === input.format_version && row.source_fingerprint === input.source_fingerprint &&
    row.content === input.content && row.position === input.position && row.coverage === input.coverage &&
    Date.parse(row.generated_at) === Date.parse(input.generated_at) &&
    Array.isArray(row.sections) && row.sections.length === input.sections.length &&
    row.sections.every((section, i) => section.text === input.sections[i].text &&
      Array.isArray(section.parts) && section.parts.length === input.sections[i].parts.length &&
      section.parts.every((p, j) => p.key === input.sections[i].parts[j].key && p.hash === input.sections[i].parts[j].hash));
}

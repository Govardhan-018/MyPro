import { describe, expect, it, vi } from 'vitest';
import { AssistantService } from '../src/assistant/assistant.service';

const user = { id: 'user-a', token: 'token' } as any;
const conversation = { id: 'conversation-a', user_id: user.id };
type Result = { data?: unknown; error: { message: string } | null; count?: number | null };
function fixture(options: { lookup?: Result; deletion?: Result; remaining?: Result; archive?: Result; create?: Result } = {}) {
  const audit = { record: vi.fn(async () => undefined) };
  const calls: Array<{ table: string; action: string; filters: unknown[][]; select?: unknown[] }> = [];
  const db = { from(table: string) {
    const row: { table: string; action: string; filters: unknown[][]; select?: unknown[] } = { table, action: 'select', filters: [] };
    let b: any;
    const result = () => {
      calls.push(row);
      if (row.action === 'delete') return options.deletion ?? { error: null };
      if (row.action === 'update') return options.archive ?? { data: { id: conversation.id }, error: null };
      if (row.action === 'insert') return options.create ?? { data: { id: 'new-conversation' }, error: null };
      if (row.table === 'assistant_messages') return options.remaining ?? { error: null, count: 0 };
      return options.lookup ?? { data: conversation, error: null };
    };
    b = {
      select: (...args: unknown[]) => { row.select = args; return b; },
      eq: (...args: unknown[]) => { row.filters.push(args); return b; },
      is: (...args: unknown[]) => { row.filters.push(args); return b; },
      delete: () => { row.action = 'delete'; return b; },
      update: () => { row.action = 'update'; return b; },
      insert: () => { row.action = 'insert'; return b; },
      maybeSingle: async () => result(), single: async () => result(),
      then: (yes: any, no: any) => Promise.resolve(result()).then(yes, no),
    };
    return b;
  }};
  const service = new AssistantService({ forUser: () => db } as any, audit as any,
    {} as any, {} as any, {} as any, {} as any, {} as any, {} as any);
  return { service, audit, calls };
}
describe('clear chat: server verification', () => {
  it('scopes deletion and exact verification to current owner and conversation', async () => {
    const x = fixture();
    expect(await x.service.clear(user, 'wipe')).toEqual({ ok: true, mode: 'wipe' });
    const writes = x.calls.filter(c => c.action === 'delete');
    expect(writes).toHaveLength(1);
    expect(writes[0]).toMatchObject({ table: 'assistant_messages', filters: [['conversation_id', conversation.id], ['user_id', user.id]] });
    const read = x.calls.find(c => c.table === 'assistant_messages' && c.action === 'select');
    expect(read).toMatchObject({ filters: [['conversation_id', conversation.id], ['user_id', user.id]], select: ['id', { count: 'exact', head: true }] });
    expect(x.audit.record).toHaveBeenCalledWith(expect.objectContaining({ action: 'assistant.chat.wipe' }));
  });
  it('does not delete after a failed conversation lookup', async () => {
    const x = fixture({ lookup: { error: { message: 'offline' } } });
    await expect(x.service.clear(user, 'wipe')).rejects.toThrow('Could not load');
    expect(x.calls.some(c => c.action === 'delete')).toBe(false);
  });
  it('does not report success after deletion fails', async () => {
    const x = fixture({ deletion: { error: { message: 'denied' } } });
    await expect(x.service.clear(user, 'wipe')).rejects.toThrow('Could not clear');
    expect(x.audit.record).not.toHaveBeenCalled();
  });
  it.each([ { error: null, count: 2 }, { error: null, count: null }, { error: { message: 'read failed' }, count: 0 } ])('does not report success if exact verification fails: %j', async remaining => {
    const x = fixture({ remaining });
    await expect(x.service.clear(user, 'wipe')).rejects.toThrow('Could not verify');
    expect(x.audit.record).not.toHaveBeenCalled();
  });
  it('archive does not report success when creation fails', async () => {
    const x = fixture({ create: { error: { message: 'offline' } } });
    await expect(x.service.clear(user, 'archive')).rejects.toThrow('new conversation could not be created');
    expect(x.calls.some(c=>c.action==='delete')).toBe(false);
  });
  it('archive does not attempt creation after failed archive update', async () => {
    const x = fixture({ archive: { error: { message: 'offline' } } });
    await expect(x.service.clear(user, 'archive')).rejects.toThrow('Could not archive');
    expect(x.calls.some(c=>c.action==='insert')).toBe(false);
  });
});

import { describe, expect, it, vi } from 'vitest';
import { LibraryService } from '../src/library/library.module';
import { PdfTextService } from '../src/library/pdf-text.module';

const user = { id: 'owner', token: 'token' } as any;
const id = '00000000-0000-4000-8000-000000000001';
const path = `${user.id}/${id}.json`;
function fake(type = 'book', stored = true) {
  const data = { id, type, title: 'Book' };
  const rpc = vi.fn(async () => ({ data: id, error: null }));
  const createSignedUploadUrl = vi.fn(async () => ({ data: { signedUrl: 'https://example.invalid/upload' }, error: null }));
  const remove = vi.fn();
  const exists = vi.fn(async () => ({ data: stored, error: null }));
  const upsert = vi.fn(async () => ({ error: null }));
  const db = { rpc, storage: { from: () => ({ createSignedUploadUrl, remove, exists }) },
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data, error: null }) }) }), upsert }) };
  const supabase = { forUser: () => db } as any;
  return { library: new LibraryService(supabase), pdf: new PdfTextService(supabase), rpc, createSignedUploadUrl, remove, exists, upsert };
}
describe('atomic library API', () => {
  it('writes validated base and details through one RPC, then reads back', async () => {
    const x = fake();
    expect(await x.library.create(user, { type: 'book', title: 'Book', status: 'want', progress: 0, details: { total_pages: 100 } })).toMatchObject({ id });
    expect(x.rpc).toHaveBeenCalledTimes(1);
    expect(x.rpc).toHaveBeenCalledWith('mypro_create_library_item', { p_item: { type: 'book', title: 'Book', status: 'want', progress: 0 }, p_details: { total_pages: 100 } });
  });
  it('does not create a base record if validation fails', async () => {
    const x = fake();
    await expect(x.library.create(user, { type: 'book', title: 'Book', status: 'want', progress: 0, details: { total_pages: -1 } })).rejects.toThrow();
    expect(x.rpc).not.toHaveBeenCalled();
  });
  it('passes position timestamp to atomic patch', async () => {
    const x = fake();
    await x.library.update(user, id, { progress: 50, details: { current_page: 50 }, position_at: '2026-12-24T00:00:00Z' });
    expect(x.rpc).toHaveBeenCalledWith('mypro_patch_library_item', { p_id: id, p_item: { progress: 50 }, p_details: { current_page: 50 }, p_position_at: '2026-12-24T00:00:00Z' });
  });
});
describe('PDF replacement protection', () => {
  it('signs an upsert without deleting existing object', async () => {
    const x = fake();
    expect(await x.pdf.uploadUrl(user, id)).toMatchObject({ path });
    expect(x.createSignedUploadUrl).toHaveBeenCalledWith(path, { upsert: true });
    expect(x.remove).not.toHaveBeenCalled();
  });
  it('refuses another book path before storage query', async () => {
    const x = fake();
    await expect(x.pdf.confirm(user, id, { path: 'owner/another.json', page_count: 5 })).rejects.toThrow('PDF path');
    expect(x.exists).not.toHaveBeenCalled(); expect(x.upsert).not.toHaveBeenCalled();
  });
  it('refuses missing object rather than recording a false sync', async () => {
    const x = fake('book', false);
    await expect(x.pdf.confirm(user, id, { path, page_count: 5 })).rejects.toThrow('has not been uploaded');
    expect(x.upsert).not.toHaveBeenCalled();
  });
  it('verifies storage exists before saving confirmation', async () => {
    const x = fake();
    expect(await x.pdf.confirm(user, id, { path, page_count: 5 })).toEqual({ ok: true });
    expect(x.exists).toHaveBeenCalledWith(path); expect(x.upsert).toHaveBeenCalledTimes(1);
  });
  it('refuses non-book uploads', async () => {
    const x = fake('note');
    await expect(x.pdf.uploadUrl(user, id)).rejects.toThrow();
    expect(x.createSignedUploadUrl).not.toHaveBeenCalled();
  });
});

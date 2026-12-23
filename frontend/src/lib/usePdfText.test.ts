import { describe, expect, it, vi } from 'vitest';
import { createServer } from 'node:http';
import { responseBytes } from './usePdfText';

vi.mock('./pdfEngine', () => ({ pdfEngine: {} }));
vi.mock('./pdfOcr', () => ({ createPdfOcr: () => ({}) }));

describe('real book download progress', () => {
  it('receives incremental progress over a deliberately slow HTTP connection', async () => {
    let finish!: () => void;
    const secondChunk = new Promise<void>((resolve) => { finish = resolve; });
    const server = createServer(async (_request, response) => {
      response.writeHead(200, { 'Content-Length': 6 });
      response.write(Buffer.from([1, 2]));
      await secondChunk;
      response.end(Buffer.from([3, 4, 5, 6]));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('No local HTTP port');
      const report = vi.fn();
      const download = responseBytes(await fetch(`http://127.0.0.1:${address.port}/book`), report);
      await vi.waitFor(() => expect(report).toHaveBeenLastCalledWith({ loaded: 2, total: 6 }));
      finish();
      expect(new Uint8Array(await download)).toEqual(new Uint8Array([1, 2, 3, 4, 5, 6]));
      expect(report).toHaveBeenLastCalledWith({ loaded: 6, total: 6 });
    } finally {
      finish();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('reports only received bytes during a slow streamed response', async () => {
    let stream!: ReadableStreamDefaultController<Uint8Array>;
    const body = new ReadableStream<Uint8Array>({ start(controller) { stream = controller; } });
    const report = vi.fn();
    const download = responseBytes(new Response(body, { headers: { 'content-length': '6' } }), report);
    stream.enqueue(new Uint8Array([1, 2]));
    await vi.waitFor(() => expect(report).toHaveBeenLastCalledWith({ loaded: 2, total: 6 }));
    stream.enqueue(new Uint8Array([3, 4]));
    await vi.waitFor(() => expect(report).toHaveBeenLastCalledWith({ loaded: 4, total: 6 }));
    stream.enqueue(new Uint8Array([5, 6]));
    stream.close();
    expect(new Uint8Array(await download)).toEqual(new Uint8Array([1, 2, 3, 4, 5, 6]));
    expect(report).toHaveBeenLastCalledWith({ loaded: 6, total: 6 });
  });

  it('does not invent a percentage for an unknown or compressed length', async () => {
    for (const headers of [new Headers(), new Headers({ 'content-length': '2', 'content-encoding': 'gzip' })]) {
      const report = vi.fn();
      await responseBytes(new Response(new Uint8Array([1, 2, 3]), { headers }), report);
      expect(report).toHaveBeenLastCalledWith({ loaded: 3 });
    }
  });

  it('rejects a failed stream rather than reporting a successful download', async () => {
    const report = vi.fn();
    let stream!: ReadableStreamDefaultController<Uint8Array>;
    const download = responseBytes(new Response(new ReadableStream({ start(controller) { stream = controller; } })), report);
    stream.enqueue(new Uint8Array([1]));
    await vi.waitFor(() => expect(report).toHaveBeenCalledWith({ loaded: 1 }));
    stream.error(new Error('Connection lost'));
    await expect(download).rejects.toThrow('Connection lost');
  });
});

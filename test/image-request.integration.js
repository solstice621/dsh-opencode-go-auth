import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { Context } from '@deepseek-ai/cordis';
import LocalAttachmentStore from '@deepseek-ai/dsh-attachment-local';
import { createOpencodeGoAdapter, PROVIDER } from '../src/index.js';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAHUlEQVQokWP4TyJgGNVABGAgRhEyGNVADKB9KAEAr639H8LdEzEAAAAASUVORK5CYII=', 'base64');

test('Go prepares both new and historical images with the host attachment store', async t => {
  const dshHome = await mkdtemp(join(tmpdir(), 'go-image-'));
  t.after(() => rm(dshHome, { recursive: true, force: true }));
  const store = new LocalAttachmentStore(new Context(), { dshHome });
  const attachment = await store.saveImage({ data: png, mediaType: 'image/png' });
  const read = t.mock.method(store, 'readImageRequest');
  const ctx = { get: key => key === 'attachments' ? store : undefined };
  // Stop at credential resolution, before any network request.
  const source = { read: t.mock.fn(async () => { throw Error('offline test'); }) };
  const adapter = createOpencodeGoAdapter(ctx, {}, source);
  const model = 'gemini-4-argon';
  const image = { role: 'user', content: [{ type: 'image', attachment }] };
  const text = { role: 'user', content: [{ type: 'text', text: 'Describe it.' }] };

  for (const messages of [[image], [image, text], [text]]) {
    read.mock.resetCalls();
    source.read.mock.resetCalls();
    await Array.fromAsync(adapter.stream({ provider: PROVIDER, model, messages }));
    assert.equal(source.read.mock.callCount(), 1);
    assert.equal(read.mock.callCount(), messages.includes(image) ? 1 : 0);
    if (messages.includes(image)) {
      const target = read.mock.calls[0].arguments[1];
      assert.deepEqual(target, adapter.imageRequestTarget(PROVIDER, model, attachment));
      if ('maxBytes' in target) {
        assert.equal(target.maxBytes, 1048576); // Harness 0.2.2
      } else {
        assert.equal(target.maxImageBytes, 786432); // 20 MiB / 20, minus base64 overhead
        assert.equal(target.imageTargetBytes, target.maxImageBytes);
      }
    }
  }
});

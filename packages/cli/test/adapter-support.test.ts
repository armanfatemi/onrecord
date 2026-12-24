import { expect, it, vi } from 'vitest';

// Stands in for a core adapter that has learned to read shell calls: it reads
// them as the function calls that the real one knows.
vi.mock('@onrecord/core/adapters', async (importOriginal) => {
  const real = await importOriginal<typeof import('@onrecord/core/adapters')>();
  const rename = (item: unknown): unknown => {
    const { type, id, call_id } = item as Record<string, unknown>;
    if (type === 'shell_call') return { type: 'function_call', call_id, name: 'shell' };
    if (type === 'shell_call_output') {
      return { ...(item as object), type: 'function_call_output', call_id: call_id ?? String(id).replace('item-', '') };
    }
    return item;
  };
  return {
    ...real,
    receiptsFromOpenAIResponses: (items: readonly unknown[]) => real.receiptsFromOpenAIResponses(items.map(rename)),
  };
});

const { openaiResponses } = await import('../src/transcripts.js');

it('accepts an item as soon as the adapter gives it a receipt', () => {
  const call = { type: 'shell_call', id: 'item-c1', call_id: 'c1' };
  const output = '{"success":false}';
  const receipt = { id: 'c1', tool: 'shell', output: { success: false } };
  expect(openaiResponses.read([call, { type: 'shell_call_output', call_id: 'c1', output }])).toEqual({ claims: [], receipts: [receipt] });
  // The adapter decides which id joins the two.
  expect(openaiResponses.read([call, { type: 'shell_call_output', id: 'item-c1', output }])).toEqual({ claims: [], receipts: [receipt] });
  expect(() => openaiResponses.read([call, { type: 'shell_call_output', call_id: 'gone', output }])).toThrow('whose call is not');
  expect(() => openaiResponses.read([{ type: 'apply_patch_future_call', call_id: 'c1' }])).toThrow('is not read');
});

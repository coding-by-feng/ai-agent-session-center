// saidRows.test.ts — the "Not sent yet" rows as the phone and the desktop read and change them (Jan 2 2027).
import { describe, expect, it, vi } from 'vitest';
import type { HttpRequest } from './http.js';
import { inOrder, movedIds, parseSaidRows, requestEditRow, requestRemoveRow, requestRowOrder, requestSendRows, ROW_FAILED_MESSAGE, ROW_GONE_MESSAGE, type SaidRow } from './saidRows.js';
import { parseProgress } from './voiceCall.js';

const line = { origin: 'http://mac:3334', token: 't' };
const row = (id: string, sending = false): SaidRow => ({ id, text: id, sending, files: [] });

describe('saidRows', () => {
  it('reads the rows of a progress answer, leaving out what is not one; none from an older Mac', () => {
    const rows = [
      { id: 'row1', text: 'make it blue', sending: false, files: [{ id: 'att1', kind: 'photo', name: 'a.png' }, { id: 'x', kind: 'virus', name: 'b' }] },
      { id: 'row2', text: 'go', sending: true }, { id: '', text: 'no id' }, { text: 'no id' }, null,
    ];
    expect(parseProgress({ rows })?.rows).toEqual([
      { id: 'row1', text: 'make it blue', sending: false, files: [{ id: 'att1', kind: 'photo', name: 'a.png' }] },
      { id: 'row2', text: 'go', sending: true, files: [] },
    ]);
    expect(parseProgress({ unsent: 'old' })?.rows).toEqual([]);
    expect(parseSaidRows('x')).toEqual([]);
  });

  it('moves one place, and stays at an end; rows on their way stay first', () => {
    const ids = ['a', 'b', 'c'];
    expect(movedIds(ids, 'b', -1)).toEqual(['b', 'a', 'c']);
    expect(movedIds(ids, 'b', 1)).toEqual(['a', 'c', 'b']);
    expect(movedIds(ids, 'a', -1)).toBe(ids);
    expect(movedIds(ids, 'c', 1)).toBe(ids);
    expect(inOrder([row('s', true), row('a'), row('b'), row('new')], ['b', 'a']).map((r) => r.id)).toEqual(['s', 'b', 'a', 'new']);
  });

  it('asks the Mac, and says why not', async () => {
    const sent: HttpRequest[] = [];
    let answer: { status: number; data: unknown } = { status: 200, data: {} };
    const http = { request: vi.fn(async (r: HttpRequest) => { sent.push(r); return answer; }) };
    expect(await requestEditRow(http, line, 'c/1', 'row1', 'blue')).toEqual({ ok: true });
    await requestRowOrder(http, line, 'c/1', ['row2', 'row1']);
    await requestRemoveRow(http, line, 'c/1', 'row1');
    await requestSendRows(http, line, 'c/1', 'queue');
    expect(sent.map((r) => [r.method, r.url.replace('http://mac:3334/api/voice/call/', ''), r.body])).toEqual([
      ['PUT', 'c%2F1/rows/row1', { text: 'blue' }], ['PUT', 'c%2F1/rows', { ids: ['row2', 'row1'] }],
      ['DELETE', 'c%2F1/rows/row1', undefined], ['POST', 'c%2F1/rows/send', { to: 'queue' }],
    ]);
    answer = { status: 404, data: {} };
    expect(await requestEditRow(http, line, 'c1', 'row1', 'x')).toEqual({ ok: false, message: ROW_GONE_MESSAGE });
    answer = { status: 409, data: { error: 'KTS is waiting on a question on the screen.' } };
    expect(await requestSendRows(http, line, 'c1', 'session')).toEqual({ ok: false, message: 'KTS is waiting on a question on the screen.' });
    http.request.mockRejectedValue(new Error('offline'));
    expect(await requestSendRows(http, line, 'c1', 'session')).toEqual({ ok: false, message: ROW_FAILED_MESSAGE });
    expect(await requestRemoveRow(http, line, 'c1', 'row1')).toEqual({ ok: false, message: ROW_FAILED_MESSAGE });
  });
});

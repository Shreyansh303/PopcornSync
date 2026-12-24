import { expect, it } from 'vitest';
import { isNew } from './trysteroSignaling.ts';

it('knows a description a relay sends again', () => {
  const sdp = (pwd: string) => `v=0\r\na=ice-ufrag:ab\r\na=ice-pwd:${pwd}\r\n`;
  expect([isNew(sdp('one')), isNew(sdp('two')), isNew(sdp('one'))]).toEqual([true, true, false]);
});

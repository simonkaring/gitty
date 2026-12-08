import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Screen } from './clients-windows.mjs';

test('Screen keeps the text a terminal shows across cursor moves, erases, colors and split chunks', () => {
  const screen = new Screen(20, 4);
  screen.write(Buffer.from('\x1b[?25l\x1b[2J\x1b[1;1Hhello \x1b[31mworld\x1b[0m'));
  screen.write(Buffer.from('\x1b[3;5Hrow three\x1b]0;title\x07'));
  // A later partial redraw: only changed cells are sent, after a cursor-forward over unchanged ones.
  screen.write(Buffer.from('\x1b[1;1HHELLO\x1b[1CW'));
  assert.deepEqual(screen.lines().map(line => line.trimEnd()), ['HELLO World', '', '    row three', '']);
  // An escape sequence and a multi-byte character split across chunks.
  const bytes = Buffer.from('\x1b[2;3Hgrüß');
  screen.write(bytes.subarray(0, 3));
  screen.write(bytes.subarray(3, bytes.length - 1));
  screen.write(bytes.subarray(bytes.length - 1));
  assert.equal(screen.lines()[1].trimEnd(), '  grüß');
  screen.write(Buffer.from('\x1b[2;1H\x1b[K'));
  assert.equal(screen.lines()[1].trim(), '');
});

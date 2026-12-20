import { StringDecoder } from 'node:string_decoder';

/** Enough of a terminal to know what is on screen: cursor moves, erases and printing, ignoring colors. */
export class Screen {
  constructor(columns, rows) {
    this.columns = columns; this.rows = rows; this.x = 0; this.y = 0; this.pending = '';
    this.grid = Array.from({ length: rows }, () => Array(columns).fill(' '));
    this.decoder = new StringDecoder('utf8');
  }
  write(chunk) {
    const s = this.pending + this.decoder.write(chunk);
    this.pending = '';
    for (let i = 0; i < s.length;) {
      if (s[i] === '\x1b') {
        const rest = s.slice(i, i + 256);
        const csi = /^\x1b\[([?>=]?)([0-9;:]*)[ -/]*([@-~])/.exec(rest);
        if (csi) { this.csi(csi[2], csi[3]); i += csi[0].length; continue; }
        const osc = /^\x1b\][\s\S]*?(\x07|\x1b\\)/.exec(s.slice(i));
        if (osc) { i += osc[0].length; continue; }
        if (/^\x1b(\[[?>=]?[0-9;:]*[ -/]*|\][\s\S]*)?$/.test(rest)) { this.pending = s.slice(i); break; } // split across chunks
        i += 2;
        continue;
      }
      const c = s[i++];
      if (c === '\r') this.x = 0;
      else if (c === '\n') this.lineFeed();
      else if (c === '\b') this.x = Math.max(0, this.x - 1);
      else if (c >= ' ') {
        if (this.x >= this.columns) { this.x = 0; this.lineFeed(); }
        this.grid[this.y][this.x++] = c;
      }
    }
  }
  lineFeed() {
    if (this.y < this.rows - 1) this.y++;
    else { this.grid.shift(); this.grid.push(Array(this.columns).fill(' ')); }
  }
  csi(params, final) {
    const n = params.split(';').map(v => Number(v) || 0);
    const count = n[0] || 1;
    const row = this.grid[this.y];
    const clamp = (v, max) => Math.max(0, Math.min(max - 1, v));
    switch (final) {
      case 'H': case 'f': this.y = clamp((n[0] || 1) - 1, this.rows); this.x = clamp((n[1] || 1) - 1, this.columns); break;
      case 'A': this.y = clamp(this.y - count, this.rows); break;
      case 'B': this.y = clamp(this.y + count, this.rows); break;
      case 'C': this.x = clamp(this.x + count, this.columns); break;
      case 'D': this.x = clamp(this.x - count, this.columns); break;
      case 'G': this.x = clamp(count - 1, this.columns); break;
      case 'd': this.y = clamp(count - 1, this.rows); break;
      case 'X': for (let x = this.x; x < Math.min(this.columns, this.x + count); x++) row[x] = ' '; break;
      case 'K': {
        const [from, to] = n[0] === 1 ? [0, this.x + 1] : n[0] === 2 ? [0, this.columns] : [this.x, this.columns];
        for (let x = from; x < to; x++) row[x] = ' ';
        break;
      }
      case 'J':
        if (n[0] === 2 || n[0] === 3) this.grid.forEach(r => r.fill(' '));
        else if (!n[0]) { for (let x = this.x; x < this.columns; x++) row[x] = ' '; for (let y = this.y + 1; y < this.rows; y++) this.grid[y].fill(' '); }
        break;
      default: break; // colors, modes and queries do not change the text
    }
  }
  lines() { return this.grid.map(r => r.join('')); }
}

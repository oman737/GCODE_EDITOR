/** Splits a source line into address words. Anything it cannot read is returned as a problem, never dropped. */
export interface Word { letter: string; value: number; hasDot: boolean; text: string }
export interface Block {
  words: Word[];
  comments: string[];
  skip: boolean;
  macro: string | null;
  problems: string[];
  /** Named program O<name>; recognised so that it can be reported. */
  tape: boolean;
}

const MACRO = /#|\[|\]|=|\b(?:IF|THEN|WHILE|GOTO|DO\d*|END\d*|POPEN|PCLOS|DPRNT|BPRNT|SETVN)\b/;

export function lexLine(raw: string): Block {
  const b: Block = { words: [], comments: [], skip: false, macro: null, problems: [], tape: false };
  let s = raw.replace(/^\uFEFF/, '').trim();
  if (s.startsWith('%')) {
    b.tape = true;
    if (s.slice(1).trim()) b.problems.push(`Text after % was not read: "${s.slice(1).trim()}"`);
    return b;
  }
  // Comments. Fanuc comments do not nest.
  let code = '', i = 0;
  while (i < s.length) {
    if (s[i] === '(') {
      const e = s.indexOf(')', i);
      if (e < 0) { b.problems.push('Comment "(" is never closed'); b.comments.push(s.slice(i + 1)); break; }
      b.comments.push(s.slice(i + 1, e).trim()); code += ' '; i = e + 1;
    } else code += s[i++];
  }
  const semi = code.indexOf(';');
  if (semi >= 0) {
    const rest = code.slice(semi + 1).trim();
    if (rest) b.problems.push(`Text after ; (end of block) was not read: "${rest}"`);
    code = code.slice(0, semi);
  }
  s = code.trim().toUpperCase();
  const slash = /^\/(\d?)\s*/.exec(s);
  if (slash) { b.skip = true; s = s.slice(slash[0].length); }
  if (MACRO.test(s)) { b.macro = s; return b; }
  s = s.replace(/^:/, 'O');
  const re = /\s*(?:([A-Z])\s*([+-]?(?:\d+\.?\d*|\.\d+))|(\S))/gy;
  let m: RegExpExecArray | null;
  while (re.lastIndex < s.length && (m = re.exec(s))) {
    if (m[3] !== undefined) {
      b.problems.push(`Cannot read "${s.slice(m.index).trim()}"`);
      break;
    }
    b.words.push({ letter: m[1], value: parseFloat(m[2]), hasDot: m[2].includes('.'), text: m[1] + m[2] });
  }
  return b;
}

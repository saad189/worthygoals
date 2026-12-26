/**
 * Dec 26 QA: the mood buttons and the empty board drew boxed question marks.
 * Icons come from ui/Icon; no screen draws an emoji or a check mark as text.
 */
import fs from 'fs';
import path from 'path';

const ROOT = path.resolve(__dirname, '../../..');
const SYMBOL = /[\p{Emoji_Presentation}✓✔✕✗]/u;

it('no screen or component draws an emoji as an icon', () => {
  const drawn = ['app', 'components', 'constants']
    .flatMap((dir) =>
      fs.readdirSync(path.join(ROOT, dir), { recursive: true, encoding: 'utf8' }).map((f) => path.join(dir, f)),
    )
    .filter((f) => /\.tsx?$/.test(f) && !f.includes('__tests__'))
    .filter((f) => SYMBOL.test(fs.readFileSync(path.join(ROOT, f), 'utf8')));
  expect(drawn).toEqual([]);
});

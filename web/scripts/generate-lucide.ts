// Generates the Lucide area-icon artifacts from the pinned `lucide-static` package:
//
// - internal/contract/contract.json: `enums.icon` and `icons` (the canonical Lucide names)
// - web/public/lucide.svg: one sprite symbol per icon, referenced as `/lucide.svg#<id>`
// - web/public/lucide.LICENSE: Lucide's ISC license notice
// - web/src/lucide-keywords.json: Lucide's search tags per icon, for the icon picker
//
// Run `bun run generate:lucide` from web/ after changing the lucide-static version, then
// `bun run format` so the generated files match the formatter's output.
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

interface PackageMeta {
  version: string;
}

type IconNode = [tag: string, attrs: Record<string, string>];

const webDir = resolve(import.meta.dirname, '..');
const rootDir = resolve(webDir, '..');
const lucideDir = resolve(webDir, 'node_modules/lucide-static');
const pkg = JSON.parse(readFileSync(resolve(lucideDir, 'package.json'), 'utf8')) as PackageMeta;
const iconNodes = JSON.parse(readFileSync(resolve(lucideDir, 'icon-nodes.json'), 'utf8')) as Record<
  string,
  IconNode[]
>;
const tags = JSON.parse(readFileSync(resolve(lucideDir, 'tags.json'), 'utf8')) as Record<
  string,
  string[]
>;

const ids = Object.keys(iconNodes).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
if (ids.length === 0) throw new Error('lucide-static: icon-nodes.json has no icons');

// The contract is the shared source of truth for validation and the CLI; keep its icon entries
// and enum in sync with the canonical Lucide set.
const contractPath = resolve(rootDir, 'internal/contract/contract.json');
const contract = JSON.parse(readFileSync(contractPath, 'utf8')) as {
  enums: Record<string, string[]>;
  icons: { id: string; label: string }[];
};
contract.enums.icon = ids;
contract.icons = ids.map((id) => ({
  id,
  label: id
    .split('-')
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' '),
}));
writeFileSync(contractPath, `${JSON.stringify(contract, null, 2)}\n`);

// One sprite per set keeps the hand-drawn chrome icons in icons.svg and the Lucide area icons
// separate; the Lucide symbols carry Lucide's own 24x24 grid and 2px stroke.
const symbols = ids.map((id) => {
  const nodes = (iconNodes[id] ?? [])
    .map(([tag, attrs]) => {
      const rendered = Object.entries(attrs)
        .map(([name, value]) => {
          const escaped = String(value)
            .replaceAll('&', '&amp;')
            .replaceAll('"', '&quot;')
            .replaceAll('<', '&lt;');
          return ` ${name}="${escaped}"`;
        })
        .join('');
      return `<${tag}${rendered}/>`;
    })
    .join('');
  return (
    `  <symbol id="${id}" viewBox="0 0 24 24" fill="none" stroke="currentColor" ` +
    `stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${nodes}</symbol>`
  );
});
writeFileSync(
  resolve(webDir, 'public/lucide.svg'),
  [
    '<svg xmlns="http://www.w3.org/2000/svg">',
    `  <!-- Generated from lucide-static v${pkg.version} by web/scripts/generate-lucide.ts. Do not edit. -->`,
    '  <!-- Lucide is ISC-licensed; see /lucide.LICENSE. -->',
    ...symbols,
    '</svg>',
    '',
  ].join('\n'),
);
writeFileSync(
  resolve(webDir, 'public/lucide.LICENSE'),
  readFileSync(resolve(lucideDir, 'LICENSE'), 'utf8'),
);

// Search keywords let the picker find icons by Lucide's tags as well as their names.
const keywords: Record<string, string> = {};
for (const id of ids) keywords[id] = (tags[id] ?? []).join(' ');
writeFileSync(
  resolve(webDir, 'src/lucide-keywords.json'),
  `${JSON.stringify(keywords, null, 2)}\n`,
);

console.log(`generated ${ids.length} Lucide icons (lucide-static v${pkg.version})`);

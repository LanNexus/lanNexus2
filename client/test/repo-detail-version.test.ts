import { expect, test } from 'bun:test';
import { compileTemplate, parse } from '@vue/compiler-sfc';
import * as Vue from 'vue';

for (const [view, selected] of [
  ['RepoGamesView', 'selectedGame'],
  ['AllRepoGamesView', 'selectedGame'],
  ['RepoServersView', 'selectedServer'],
] as const) {
  const source = await Bun.file(new URL(`../src/views/${view}.vue`, import.meta.url)).text();
  const template = parse(source).descriptor.template!.content;
  const section = template.match(/<div>\s*<p class="text-xs opacity-60">Server version<\/p>[\s\S]*?<\/div>/)?.[0];
  if (!section) throw new Error(`${view} is missing the server version`);
  const compiled = compileTemplate({ source: section, filename: `${view}.vue`, id: view });
  const dependencies: Record<string, unknown> = {};
  const code = compiled.code.replace(/import \{([^}]+)\} from "vue"/g, (_, names: string) => {
    for (const name of names.split(',')) {
      const [original, alias] = name.trim().split(/\s+as\s+/);
      dependencies[alias ?? original!] = (Vue as Record<string, unknown>)[original!];
    }
    return '';
  }).replace('export function render', 'function render');
  const render = new Function(...Object.keys(dependencies), `${code}\nreturn render;`)(...Object.values(dependencies));

  test.each([[{ appVersion: '2.3.4' }, '2.3.4'], [{}, 'Unknown'], [{ appVersion: '' }, 'Unknown'], [{ appVersion: 3 }, 'Unknown']])(
    `${view} renders the source version or fallback`, (item, expected) => {
      const tree = render({ [selected]: item }, []);
      expect(tree.children[1].children).toBe(expected);
    },
  );
}
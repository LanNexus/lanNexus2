import type { Extension, Text } from '@codemirror/state';
import { StreamLanguage } from '@codemirror/language';
import { json } from '@codemirror/lang-json';
import { yaml } from '@codemirror/lang-yaml';
import { xml } from '@codemirror/lang-xml';
import { properties } from '@codemirror/legacy-modes/mode/properties';
import { toml } from '@codemirror/legacy-modes/mode/toml';
import type { Completion, CompletionContext, CompletionResult } from '@codemirror/autocomplete';

export type ConfigEditorLanguage = 'json' | 'yaml' | 'xml' | 'properties' | 'toml' | 'plain';
export const SYNTAX_MAX_CHARACTERS = 256 * 1024;
export const SYNTAX_MAX_LINE_CHARACTERS = 20_000;

const BUILTIN_CONFIG_PLACEHOLDERS: Record<string, string> = {
  port: 'Server launch port',
  queryPort: 'Game query port',
  ipAddress: 'Agent IP address',
  maxPlayers: 'Maximum players',
  reconPort: 'RCON port',
  reconPassword: 'RCON password',
};

export function configPlaceholderCompletion(keys: readonly string[]) {
  const names = Array.from(new Set(keys)).filter(key => key.trim() && !/[{}\r\n]/.test(key) && !Object.hasOwn(BUILTIN_CONFIG_PLACEHOLDERS, key));
  const aliases = names.map(key => key.trim().replace(/\s+/g, '-').toUpperCase());
  const options: Completion[] = [
    ...Object.entries(BUILTIN_CONFIG_PLACEHOLDERS).map(([label, detail]) => ({ label, detail })),
    ...names.map((key, index) => {
      const alias = aliases[index]!;
      const label = aliases.indexOf(alias) === aliases.lastIndexOf(alias) && !names.some(name => name === alias && name !== key) ? alias : key;
      return { label, detail: key === label ? 'Server Configuration' : key };
    }),
  ].map(option => ({
    ...option,
    apply: (view, completion, from, to) => {
      const end = view.state.sliceDoc(to, to + 2) === '}}' ? to + 2 : to;
      view.dispatch({ changes: { from, to: end, insert: `${completion.label}}}` }, selection: { anchor: from + completion.label.length + 2 } });
    },
  }));
  return (context: CompletionContext): CompletionResult | null => {
    const match = context.matchBefore(/\{\{[^{}\r\n]*/);
    if (!match) return null;
    return { from: match.from + 2, options, validFor: /^[^{}\r\n]*$/ };
  };
}

export function detectConfigEditorLanguage(filename: string): ConfigEditorLanguage {
  const name = filename.split(/[/\\]/).pop()?.toLowerCase() ?? '';
  if (name === '.env' || name.startsWith('.env.')) return 'properties';
  const dot = name.lastIndexOf('.');
  const extension = dot < 0 ? '' : name.slice(dot + 1);
  switch (extension) {
    case 'json': case 'jsonc': return 'json';
    case 'yaml': case 'yml': return 'yaml';
    case 'xml': return 'xml';
    case 'ini': case 'cfg': case 'conf': case 'properties': case 'env': return 'properties';
    case 'toml': return 'toml';
    default: return 'plain';
  }
}

/** Limits measure UTF-16 code units, not the separate server UTF-8 save limit. */
export function shouldUsePlainText(contents: string | Text): boolean {
  if (contents.length > SYNTAX_MAX_CHARACTERS) return true;
  if (typeof contents !== 'string') {
    const lines = contents.iterLines();
    while (!lines.next().done) {
      if (lines.value.length > SYNTAX_MAX_LINE_CHARACTERS) return true;
    }
    return false;
  }
  let lineLength = 0;
  for (let index = 0; index < contents.length; index++) {
    const character = contents.charCodeAt(index);
    if (character === 10 || character === 13) lineLength = 0;
    else if (++lineLength > SYNTAX_MAX_LINE_CHARACTERS) return true;
  }
  return false;
}

export function configEditorLanguageExtension(language: ConfigEditorLanguage): Extension {
  switch (language) {
    case 'json': return json(); // JSONC is highlighted best-effort, without validation or rewriting.
    case 'yaml': return yaml();
    case 'xml': return xml();
    case 'properties': return StreamLanguage.define(properties);
    case 'toml': return StreamLanguage.define(toml);
    default: return [];
  }
}

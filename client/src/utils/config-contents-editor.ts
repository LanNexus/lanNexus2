import type { Extension, Text } from '@codemirror/state';
import { StreamLanguage } from '@codemirror/language';
import { json } from '@codemirror/lang-json';
import { yaml } from '@codemirror/lang-yaml';
import { xml } from '@codemirror/lang-xml';
import { properties } from '@codemirror/legacy-modes/mode/properties';
import { toml } from '@codemirror/legacy-modes/mode/toml';

export type ConfigEditorLanguage = 'json' | 'yaml' | 'xml' | 'properties' | 'toml' | 'plain';
export const SYNTAX_MAX_CHARACTERS = 256 * 1024;
export const SYNTAX_MAX_LINE_CHARACTERS = 20_000;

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

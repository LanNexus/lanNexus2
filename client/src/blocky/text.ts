/**
 * Template-literal text engine and the text_compose mutator.
 *
 * The text system compiles to JavaScript template literals:
 *   text_literal  -> `...` with {{expression}} interpolation
 *   text_compose  -> a single merged template literal built from its parts
 */
import * as Blockly from 'blockly';

export const TEXT_COMPOSE_MUTATOR_NAME = 'text_compose_mutator';

/** Shape added to a block by the text_compose mutator mixin. */
interface TextComposeBlock extends Blockly.Block {
  itemCount_: number;
  updateShape_: () => void;
}

const TEXT_COMPOSE_TYPE = 'text_compose';
const TEXT_COMPOSE_CONTAINER_TYPE = 'text_compose_container';
const TEXT_COMPOSE_ITEM_TYPE = 'text_compose_item';
const TEXT_LITERAL_TYPE = 'text_literal';

/** Input name for the part at the given index (0 -> VALUE_INPUT). */
function partInputName(index: number): string {
  return index === 0 ? 'VALUE_INPUT' : `VALUE_INPUT_${index}`;
}

/** Escape literal text for inclusion inside a JS template literal. */
export function escapeTemplateText(text: string): string {
  return text
    .replace(/\\/g, '\\\\')
    .replace(/`/g, '\\`')
    .replace(/\$\{/g, '\\${');
}

/**
 * Convert a raw user field value into template-literal INNER content.
 * - `{{ expression }}` becomes `${expression}` (trimmed).
 * - Literal parts escape `\`, `` ` ``, and `${`.
 */
export function compileTextLiteral(value: string): string {
  let out = '';
  let last = 0;
  const re = /\{\{([\s\S]*?)\}\}/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(value)) !== null) {
    out += escapeTemplateText(value.slice(last, match.index));
    out += '${' + match[1].trim() + '}';
    last = match.index + match[0].length;
  }
  out += escapeTemplateText(value.slice(last));
  return out;
}

/**
 * Adapt a connected block's generated code into a template-literal segment.
 * - Quoted string literals ("..." / '...') and template literals (`...`) have
 *   their quotes/backticks stripped and are inlined.
 * - Anything else (a bare expression) is wrapped in `${...}`.
 */
export function toTemplateSegment(code: string): string {
  const trimmed = code.trim();
  if (trimmed.length >= 2) {
    const first = trimmed[0];
    const last = trimmed[trimmed.length - 1];
    if ((first === '`' && last === '`') || (first === '"' && last === '"') || (first === "'" && last === "'")) {
      return trimmed.slice(1, -1);
    }
  }
  return '${' + code + '}';
}

/** Join segments and wrap in backticks. Empty parts are dropped. */
export function mergeAsTemplateLiteral(parts: string[]): string {
  const joined = parts.filter((part) => part.length > 0).join('');
  return '`' + joined + '`';
}

/** Make a user-supplied variable name a safe JS identifier. */
export function escapeIdentifier(name: string): string {
  let id = name.trim().replace(/[^A-Za-z0-9_$]/g, '_');
  if (!id || /^[0-9]/.test(id)) id = '_' + id;
  return id;
}

/**
 * Mutator mixin for text_compose. Modeled on Blockly's built-in text_join
 * mutator, but with VALUE_INPUT / VALUE_INPUT_N input names.
 */
export const TEXT_COMPOSE_MUTATOR = {
  itemCount_: 0,

  mutationToDom(this: TextComposeBlock): Element {
    const doc = Blockly.utils.xml.createElement('mutation');
    doc.setAttribute('items', String(this.itemCount_));
    return doc;
  },

  domToMutation(this: TextComposeBlock, xml: Element): void {
    const items = xml.getAttribute('items');
    this.itemCount_ = items ? parseInt(items, 10) : 0;
    this.updateShape_();
  },

  saveExtraState(this: TextComposeBlock): { itemCount: number } {
    return { itemCount: this.itemCount_ };
  },

  loadExtraState(this: TextComposeBlock, state: { itemCount?: number } | null): void {
    this.itemCount_ = state?.itemCount ?? 0;
    this.updateShape_();
  },

  decompose(this: TextComposeBlock, workspace: Blockly.Workspace): Blockly.Block {
    const container = workspace.newBlock(TEXT_COMPOSE_CONTAINER_TYPE) as Blockly.BlockSvg;
    container.initSvg();
    let connection = container.getInput('STACK')?.connection ?? null;
    for (let i = 0; i < this.itemCount_; i++) {
      const item = workspace.newBlock(TEXT_COMPOSE_ITEM_TYPE) as Blockly.BlockSvg;
      item.initSvg();
      if (item.previousConnection && connection) {
        connection.connect(item.previousConnection);
      }
      connection = item.nextConnection;
    }
    return container;
  },

  compose(this: TextComposeBlock, containerBlock: Blockly.Block): void {
    const itemConnections: Array<Blockly.Connection | null> = [];
    let itemBlock = containerBlock.getInputTargetBlock('STACK');
    while (itemBlock) {
      if (!itemBlock.isInsertionMarker()) {
        itemConnections.push((itemBlock as unknown as { valueConnection_?: Blockly.Connection | null }).valueConnection_ ?? null);
      }
      itemBlock = itemBlock.getNextBlock();
    }

    for (let i = 0; i < this.itemCount_; i++) {
      const connection = this.getInput(partInputName(i))?.connection?.targetConnection ?? null;
      if (connection && !itemConnections.includes(connection)) {
        connection.disconnect();
      }
    }

    this.itemCount_ = itemConnections.length;
    this.updateShape_();

    for (let i = 0; i < this.itemCount_; i++) {
      const connection = itemConnections[i];
      if (connection) {
        connection.reconnect(this, partInputName(i));
      }
    }

    // Nested text_compose children are not allowed; unplug them.
    for (let i = 0; i < this.itemCount_; i++) {
      const target = this.getInputTargetBlock(partInputName(i));
      if (target && target.type === TEXT_COMPOSE_TYPE && !target.isShadow()) {
        target.unplug();
      }
    }
  },

  saveConnections(this: TextComposeBlock, rootBlock: Blockly.Block): void {
    let item = rootBlock.getInputTargetBlock('STACK');
    let index = 0;
    while (item) {
      if (item.isInsertionMarker()) {
        item = item.getNextBlock();
        continue;
      }
      const input = this.getInput(partInputName(index));
      (item as unknown as { valueConnection_?: Blockly.Connection | null }).valueConnection_ =
        input?.connection?.targetConnection ?? null;
      item = item.getNextBlock();
      index++;
    }
  },

  updateShape_(this: TextComposeBlock): void {
    for (let i = 0; i < this.itemCount_; i++) {
      const name = partInputName(i);
      if (!this.getInput(name)) {
        const input = this.appendValueInput(name);
        input.setCheck('String');
        input.connection?.setShadowState({ type: TEXT_LITERAL_TYPE });
      }
    }
    for (let i = this.itemCount_; this.getInput(partInputName(i)); i++) {
      this.removeInput(partInputName(i));
    }
  },
};

/** Register the text_compose mutator extension (idempotent). */
export function registerTextComposeMutator(blockly: typeof Blockly): void {
  if (blockly.Extensions.isRegistered(TEXT_COMPOSE_MUTATOR_NAME)) return;
  blockly.Extensions.registerMutator(
    TEXT_COMPOSE_MUTATOR_NAME,
    TEXT_COMPOSE_MUTATOR,
    function (this: TextComposeBlock) {
      this.itemCount_ = 1;
      this.updateShape_();
    },
    [TEXT_COMPOSE_ITEM_TYPE],
  );
}

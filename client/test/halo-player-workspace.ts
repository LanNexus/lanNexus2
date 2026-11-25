type Block = { type: string; fields?: Record<string, unknown>; inputs?: Record<string, unknown>; extraState?: Record<string, unknown>; next?: { block: Block } };
const block = (type: string, inputs?: Record<string, unknown>, fields?: Record<string, unknown>): Block => ({ type, ...(inputs ? { inputs } : {}), ...(fields ? { fields } : {}) });
const value = (item: Block) => ({ block: item });
const text = (valueText: string) => value(block('text_literal', undefined, { VALUE: valueText }));
const number = (numberValue: number) => value(block('number_value', undefined, { VALUE: numberValue }));
const big = (bigValue: string) => value(block('bigint_value', undefined, { VALUE: bigValue }));
const get = (name: string) => value({ type: 'get_variable', fields: { VAR_NAME: name }, extraState: { varName: name } });
const username = () => value(block('username_variable'));
const compose = (...items: unknown[]) => value({ type: 'text_compose', extraState: { itemCount: items.length }, inputs: Object.fromEntries(items.map((item, index) => [index ? `VALUE_INPUT_${index}` : 'VALUE_INPUT', item])) });
const op = (left: unknown, operator: string, right: unknown) => value(block('bigint_operation', { LEFT: left, RIGHT: right }, { OP: operator }));
const set = (name: string, input: unknown) => block('set_variable', { VALUE: input }, { VAR_NAME: name });
const section = (address: string, data: unknown) => block('hex_section', { ADDRESS: text(address), DATA: data });

export function haloPlayerWorkspace(profileType: 'player' | 'variant' = 'player') {
  const choice = (variant: unknown, player: unknown) => value(block('text_if_equal', { LEFT: get('profileType'), RIGHT: text('variant'), THEN: variant, ELSE: player }));
  const type = set('profileType', text(profileType));
  const hash = set('dirHash', big('1469598103934665603n'));
  const character = value(block('text_char_code', { TEXT: username(), INDEX: get('INDEX') }));
  const update = block('assign_variable', { VALUE: value(block('bigint_as_uint_n', {
    BITS: number(64), VALUE: op(op(get('dirHash'), '^', value(block('to_bigint', { VALUE: character }))), '*', big('1099511628211n')),
  })) }, { VAR_NAME: 'dirHash' });
  const loop = block('for_index', { END: value(block('text_length_value', { TEXT: username() })), DO: value(update) }, { VAR_NAME: 'INDEX' });
  const folderName = set('folderName', value(block('text_pad_start', {
    TEXT: value(block('text_uppercase', { TEXT: value(block('number_to_string', {
      VALUE: op(get('dirHash'), '&', big('0xffffffffffffn')), RADIX: number(16),
    })) })), LENGTH: number(12), PAD: text('0'),
  })));
  const nameHex = set('nameHex', value(block('utf16le_encode', { TEXT: username() })));
  const paddedName = value(block('text_pad_end', { TEXT: get('nameHex'), LENGTH: number(48), PAD: text('0') }));
  const variantData = [
    '02000000', '00000000', '03000000', '00000000', '000000000000000000000000',
    '2c010000', '00000000', '0000803f', '0f000000', '00000000', '02000000',
    '000000000000000000000000000000000000000000000000', '01000000',
  ].join('');
  const profileData = set('profileData', compose(paddedName, choice(text(variantData), text('ffff00000000000000000000000000000000030000000000'))));
  const signature = set('signature', value(block('sha1_prefix', {
    PREFIX: text('68616c6f2d6c696e757820636f6e74656e74207369676e617475726500'), BYTES: get('profileData'),
  })));
  const parentPath = compose(value(block('installpath_variable')), text('/u/UDATA'));
  const folder = block('create_folder', { PATH: parentPath, NAME: get('folderName') });
  const profilePath = set('profilePath', compose(value(block('installpath_variable')), text('/u/UDATA/'), get('folderName')));
  const metadata = block('create_hex_file_dynamic', {
    PATH: get('profilePath'), NAME: text('SaveMeta.xbx'), SIZE: value(block('hex_byte_length', { HEX: get('nameHex') })),
    SECTIONS: value(section('0', get('nameHex'))),
  });
  const profileSection = section('0', get('profileData'));
  profileSection.next = value(block('hex_section', { ADDRESS: choice(text('104'), text('48')), DATA: get('signature') }));
  const profile = block('create_hex_file', { PATH: get('profilePath'), NAME: choice(text('blam.lst'), text('blam.sav')), SECTIONS: value(profileSection) }, { BUFFER_SIZE: 512 });
  const launch = block('run_block', { gameEXE: value(block('gameexe_variable')) });
  const guard = block('assert_text_length', { TEXT: username() }, { MIN: 1, MAX: 11 });
  const chain = [guard, type, hash, loop, folderName, nameHex, profileData, signature, folder, profilePath, metadata, profile, launch];
  for (let index = 0; index < chain.length - 1; index++) chain[index]!.next = value(chain[index + 1]!);
  return { blocks: { languageVersion: 0, blocks: [{ type: 'start_block', x: 40, y: 40, next: value(guard) }] } };
}
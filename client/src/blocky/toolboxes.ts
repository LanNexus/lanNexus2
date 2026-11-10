/**
 * Toolbox definitions for the Blocky catalog.
 */
import type * as Blockly from 'blockly';
import { BLOCK_TYPES } from './blocks';
import { setServerConfigs } from './variables';
import type { EditorType, ServerConfig } from './types';

export interface ToolboxConfigParams {
  editorType: EditorType;
  includeGameKey: boolean;
  serverConfigs: ServerConfig[];
  customVars: boolean;
}

function blockItem(type: string): Blockly.utils.toolbox.BlockInfo {
  return { kind: 'block', type };
}

function category(
  name: string,
  colour: string,
  types: string[],
): Blockly.utils.toolbox.StaticCategoryInfo {
  return {
    kind: 'category',
    name,
    colour,
    contents: types.map(blockItem),
    id: undefined,
    categorystyle: undefined,
    cssconfig: undefined,
    hidden: undefined,
  };
}

const GAME_VARIABLES = [
  BLOCK_TYPES.GAMEEXE_VARIABLE,
  BLOCK_TYPES.USERNAME_VARIABLE,
  BLOCK_TYPES.GAMEID_VARIABLE,
  BLOCK_TYPES.GAMENAME_VARIABLE,
  BLOCK_TYPES.INSTALLPATH_VARIABLE,
  BLOCK_TYPES.GAMETYPE_VARIABLE,
];

const SERVER_VARIABLES = [
  BLOCK_TYPES.GAMEEXE_VARIABLE,
  BLOCK_TYPES.PORT_VARIABLE,
  BLOCK_TYPES.MAXPLAYERS_VARIABLE,
  BLOCK_TYPES.IP_VARIABLE,
  BLOCK_TYPES.GAMEID_VARIABLE,
  BLOCK_TYPES.GAMENAME_VARIABLE,
  BLOCK_TYPES.INSTALLPATH_VARIABLE,
  BLOCK_TYPES.GAMETYPE_VARIABLE,
  BLOCK_TYPES.QUERYPORT_VARIABLE,
];

const BOTH_VARIABLES = [
  BLOCK_TYPES.GAMEEXE_VARIABLE,
  BLOCK_TYPES.USERNAME_VARIABLE,
  BLOCK_TYPES.PORT_VARIABLE,
  BLOCK_TYPES.MAXPLAYERS_VARIABLE,
  BLOCK_TYPES.IP_VARIABLE,
  BLOCK_TYPES.GAMEID_VARIABLE,
  BLOCK_TYPES.GAMENAME_VARIABLE,
  BLOCK_TYPES.INSTALLPATH_VARIABLE,
  BLOCK_TYPES.GAMETYPE_VARIABLE,
  BLOCK_TYPES.QUERYPORT_VARIABLE,
];

function variablesFor(editorType: EditorType, includeGameKey: boolean): string[] {
  const base =
    editorType === 'game' ? GAME_VARIABLES : editorType === 'server' ? SERVER_VARIABLES : BOTH_VARIABLES;
  return includeGameKey ? [...base, BLOCK_TYPES.GAMEKEY_VARIABLE] : [...base];
}

const FILE_TYPES = [
  BLOCK_TYPES.CREATE_FILE,
  BLOCK_TYPES.REMOVE_FILE,
  BLOCK_TYPES.COPY_FILE,
  BLOCK_TYPES.MOVE_FILE,
  BLOCK_TYPES.LINE_LITERAL,
  BLOCK_TYPES.FIND_REPLACE_IN_FILE,
  BLOCK_TYPES.APPEND_FILE,
];

const HEX_TYPES = [
  BLOCK_TYPES.CREATE_HEX_FILE,
  BLOCK_TYPES.HEX_SECTION,
  BLOCK_TYPES.UTF16LE_ENCODE,
  BLOCK_TYPES.ANSI_ENCODE,
];

const FOLDER_TYPES = [
  BLOCK_TYPES.CREATE_FOLDER,
  BLOCK_TYPES.REMOVE_FOLDER,
  BLOCK_TYPES.COPY_FOLDER,
  BLOCK_TYPES.MOVE_FOLDER,
];

const REGISTRY_TYPES = [BLOCK_TYPES.EDIT_REGISTRY, BLOCK_TYPES.DELETE_REGISTRY];

const AGENT_TYPES = [
  BLOCK_TYPES.GET_OR_START_SERVER,
  BLOCK_TYPES.GAME_SERVER_IP,
  BLOCK_TYPES.GAME_SERVER_PORT,
  BLOCK_TYPES.GAME_SERVER_ADDRESS,
];

/** Build a game/server toolbox. */
export function createToolboxConfig(params: ToolboxConfigParams): Blockly.utils.toolbox.ToolboxInfo {
  const { editorType, includeGameKey, serverConfigs, customVars } = params;
  setServerConfigs(serverConfigs);

  const isServer = editorType === 'server' || editorType === 'both';
  const isGame = editorType === 'game' || editorType === 'both';

  const runTypes: string[] = [BLOCK_TYPES.RUN];
  if (isServer) runTypes.push(BLOCK_TYPES.RUN_COMMAND);
  runTypes.push(BLOCK_TYPES.KEY_VALUE_PAIR, BLOCK_TYPES.KEY_EQUALS_VALUE_PAIR);

  const contents: Blockly.utils.toolbox.ToolboxItemInfo[] = [
    category('Run', '#2ea85a', runTypes),
    category('File', '#5b93d4', FILE_TYPES),
  ];
  if (isServer) {
    contents.push(category('Configs', '#e8913a', [BLOCK_TYPES.DOWNLOAD_SERVER_CONFIG]));
  }
  if (isGame) {
    contents.push(category('Agent', '#7566c2', AGENT_TYPES));
  }
  contents.push(
    category('Hex File', '#6c5292', HEX_TYPES),
    category('Folder', '#3da882', FOLDER_TYPES),
    category('Registry', '#e05252', REGISTRY_TYPES),
    category('Variables', '#4fb6d8', variablesFor(editorType, includeGameKey)),
  );
  if (customVars) {
    contents.push(
      category('Custom Vars', '#c96a1a', [
        BLOCK_TYPES.CUSTOM_VAR_FRAME,
        BLOCK_TYPES.CUSTOM_VARIABLE,
        BLOCK_TYPES.SET_VARIABLE,
        BLOCK_TYPES.GET_VARIABLE,
      ]),
    );
  }
  contents.push(category('Text', '#d7c768', [BLOCK_TYPES.TEXT_COMPOSE]));

  return { kind: 'categoryToolbox', contents };
}

/** Build the package installer toolbox. */
export function createPackageToolboxConfig(): Blockly.utils.toolbox.ToolboxInfo {
  return {
    kind: 'categoryToolbox',
    contents: [
      category('Install', '#c87941', [
        BLOCK_TYPES.RUN_INSTALLER,
        BLOCK_TYPES.INSTALLER_ARG,
        BLOCK_TYPES.INSTALLER_ARG_STRING,
        BLOCK_TYPES.EXTRACT_ARCHIVE,
      ]),
      category('Variables', '#4fb6d8', [
        BLOCK_TYPES.PACKAGE_FILE_VARIABLE,
        BLOCK_TYPES.PACKAGE_LOCATION_VARIABLE,
      ]),
      category('Text', '#d7c768', [BLOCK_TYPES.TEXT_COMPOSE]),
    ],
  };
}

/** Fallback toolbox used when no editor type is supplied. */
export const toolboxConfig: Blockly.utils.toolbox.ToolboxInfo = {
  kind: 'categoryToolbox',
  contents: [
    category('Run', '#2ea85a', [
      BLOCK_TYPES.RUN,
      BLOCK_TYPES.RUN_COMMAND,
      BLOCK_TYPES.KEY_VALUE_PAIR,
      BLOCK_TYPES.KEY_EQUALS_VALUE_PAIR,
    ]),
    category('File', '#5b93d4', FILE_TYPES),
    category('Configs', '#e8913a', [BLOCK_TYPES.DOWNLOAD_SERVER_CONFIG]),
    category('Hex File', '#6c5292', HEX_TYPES),
    category('Folder', '#3da882', FOLDER_TYPES),
    category('Registry', '#e05252', REGISTRY_TYPES),
    category('Variables', '#4fb6d8', [
      BLOCK_TYPES.GAMEEXE_VARIABLE,
      BLOCK_TYPES.PORT_VARIABLE,
      BLOCK_TYPES.MAXPLAYERS_VARIABLE,
      BLOCK_TYPES.GAMEID_VARIABLE,
      BLOCK_TYPES.GAMENAME_VARIABLE,
      BLOCK_TYPES.INSTALLPATH_VARIABLE,
      BLOCK_TYPES.GAMETYPE_VARIABLE,
    ]),
    category('Text', '#d7c768', [BLOCK_TYPES.TEXT_COMPOSE]),
  ],
};

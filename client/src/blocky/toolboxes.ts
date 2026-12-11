// Toolbox Configuration
import type * as Blockly from 'blockly';
import { setCustomVars } from './blocks.js';
import { bindServerToolboxContext } from './server-context';
import type { ServerWorkspaceContext } from './server-context';
import type { ScriptOperation } from './operation-context';

export const toolboxConfig: Blockly.utils.toolbox.ToolboxDefinition = {
    "kind": "categoryToolbox",
    "contents": [
        {
            "kind": "category",
            "name": "Run",
            "colour": "#2ea85a",
            "contents": [
                {
                    "kind": "block",
                    "type": "run_block"
                },
                {
                    "kind": "block",
                    "type": "key_value_pair"
                },
                {
                    "kind": "block",
                    "type": "key_equals_value_pair"
                }
            ]
        },
        {
            "kind": "category",
            "name": "File",
            "colour": "#5b93d4",
            "contents": [
                {
                    "kind": "block",
                    "type": "create_file"
                },
                {
                    "kind": "block",
                    "type": "remove_file"
                },
                {
                    "kind": "block",
                    "type": "copy_file"
                },
                {
                    "kind": "block",
                    "type": "move_file"
                },
                {
                    "kind": "block",
                    "type": "line_literal"
                },
                {
                    "kind": "block",
                    "type": "find_replace_in_file"
                },
                {
                    "kind": "block",
                    "type": "append_file"
                }
            ]
        },
        {
            "kind": "category",
            "name": "Configs",
            "colour": "#e8913a",
            "contents": [
                {
                    "kind": "block",
                    "type": "download_server_config"
                }
            ]
        },
        {
            "kind": "category",
            "name": "Hex File",
            "colour": "#6c5292",
            "contents": [
                {
                    "kind": "block",
                    "type": "create_hex_file"
                },
                { "kind": "block", "type": "create_hex_file_dynamic" },
                { "kind": "block", "type": "hex_byte_length" },
                {
                    "kind": "block",
                    "type": "hex_section"
                },
                {
                    "kind": "block",
                    "type": "utf16le_encode"
                },
                {
                    "kind": "block",
                    "type": "ansi_encode"
                }
            ]
        },
        {
            "kind": "category",
            "name": "Signing",
            "colour": "#168978",
            "contents": [{ "kind": "block", "type": "sha1_prefix" }, { "kind": "block", "type": "hex_to_bytes" }]
        },
        {
            "kind": "category",
            "name": "Folder",
            "colour": "#3da882",
            "contents": [
                {
                    "kind": "block",
                    "type": "create_folder"
                },
                {
                    "kind": "block",
                    "type": "remove_folder"
                },
                {
                    "kind": "block",
                    "type": "copy_folder"
                },
                {
                    "kind": "block",
                    "type": "move_folder"
                }
            ]
        },

        {
            "kind": "category",
            "name": "Registry",
            "colour": "#e05252",
            "contents": [
                {
                    "kind": "block",
                    "type": "edit_registry"
                },
                {
                    "kind": "block",
                    "type": "delete_registry"
                }
            ]
        },
        {
            "kind": "category",
            "name": "Variables",
            "colour": "#4fb6d8",
            "contents": [
                {
                    "kind": "block",
                    "type": "gameexe_variable"
                },
                {
                    "kind": "block",
                    "type": "port_variable"
                },
                {
                    "kind": "block",
                    "type": "maxplayers_variable"
                },
                {
                    "kind": "block",
                    "type": "gameid_variable"
                },
                {
                    "kind": "block",
                    "type": "gamename_variable"
                },
                {
                    "kind": "block",
                    "type": "installpath_variable"
                },
                {
                    "kind": "block",
                    "type": "gametype_variable"
                }
            ]
        },
        {
            "kind": "category",
            "name": "Math",
            "colour": "#4772ad",
            "contents": [
                { "kind": "block", "type": "number_value" },
                { "kind": "block", "type": "bigint_value" },
                { "kind": "block", "type": "to_bigint" },
                { "kind": "block", "type": "bigint_as_uint_n" },
                { "kind": "block", "type": "bigint_operation" },
                { "kind": "block", "type": "number_to_string" }
            ]
        },
        {
            "kind": "category",
            "name": "Control",
            "colour": "#7d6aaf",
            "contents": [{ "kind": "block", "type": "for_index" }, { "kind": "block", "type": "assert_text_length" }]
        },
        {
            "kind": "category",
            "name": "Custom Vars",
            "colour": "#c96a1a",
            "contents": [
                { "kind": "block", "type": "set_variable" },
                { "kind": "block", "type": "assign_variable" },
                { "kind": "block", "type": "get_variable" }
            ]
        },
        {
            "kind": "category",
            "name": "Text",
            "colour": "#d7c768",
            "contents": [
                // {
                //     "kind": "block",
                //     "type": "text_literal"
                // },
                {
                    "kind": "block",
                    "type": "text_compose"
                },
                { "kind": "block", "type": "text_length_value" },
                { "kind": "block", "type": "text_if_equal" },
                { "kind": "block", "type": "text_char_code" },
                { "kind": "block", "type": "text_uppercase" },
                { "kind": "block", "type": "text_lowercase" },
                { "kind": "block", "type": "text_pad_start" },
                { "kind": "block", "type": "text_pad_end" }
            ]
        }
    ]

};

export interface ToolboxOptions extends ServerWorkspaceContext {
    operation?: ScriptOperation;
    editorType?: 'game' | 'server' | 'both';
    includeGameKey?: boolean;
    customVars?: boolean | { name: string; value: string }[];
}

export const createToolboxConfig = (options: ToolboxOptions = {}): Blockly.utils.toolbox.ToolboxDefinition => {
    if (Array.isArray(options.customVars)) setCustomVars(options.customVars);

    const isServer = options.editorType === 'server' || options.editorType === 'both';
    const isGame = options.editorType !== 'server';

    // Game editor: game-focused variables (no port/maxplayers)
    // Server editor: server-focused variables (port, maxplayers; no gamekey)
    const variablesContents: Blockly.utils.toolbox.ToolboxItemInfo[] = isServer
        ? [
            { kind: "block", type: "gameexe_variable" },
            { kind: "block", type: "port_variable" },
            { kind: "block", type: "maxplayers_variable" },
            { kind: "block", type: "ip_variable" },
            { kind: "block", type: "gameid_variable" },
            { kind: "block", type: "gamename_variable" },
            { kind: "block", type: "installpath_variable" },
            { kind: "block", type: "gametype_variable" },
            { kind: "block", type: "queryport_variable" },
            { kind: "block", type: "reconport_variable" },
            { kind: "block", type: "reconpass_variable" },
        ]
        : [
            { kind: "block", type: "gameexe_variable" },
            { kind: "block", type: "username_variable" },
            { kind: "block", type: "gameid_variable" },
            { kind: "block", type: "gamename_variable" },
            { kind: "block", type: "installpath_variable" },
            { kind: "block", type: "gametype_variable" },
        ];

    if (options.editorType === 'both') {
        variablesContents.splice(1, 0, { kind: "block", type: "username_variable" });
    }

    if (options.includeGameKey) {
        variablesContents.push({ kind: "block", type: "gamekey_variable" });
    }

    const contents: Blockly.utils.toolbox.ToolboxItemInfo[] = [
        {
            kind: "category",
            name: "Run",
            colour: "#2ea85a",
            contents: [
                { kind: "block", type: "run_block" },
                ...(isServer && options.operation !== 'join' ? [{ kind: "block" as const, type: "run_command" }] : []),
                { kind: "block", type: "key_value_pair" },
                { kind: "block", type: "key_equals_value_pair" },
                ...(isGame && options.operation === 'join' ? [{ kind: "block" as const, type: "launch_argument" }] : []),
            ]
        },
        {
            kind: "category",
            name: "File",
            colour: "#5b93d4",
            contents: [
                { kind: "block", type: "create_file" },
                { kind: "block", type: "remove_file" },
                { kind: "block", type: "copy_file" },
                { kind: "block", type: "move_file" },
                { kind: "block", type: "line_literal" },
                { kind: "block", type: "find_replace_in_file" },
                ...(isGame ? [
                    { kind: "block" as const, type: "set_ini_value" },
                    { kind: "block" as const, type: "set_gvas_name" },
                    { kind: "block" as const, type: "find_subfolder" },
                ] : []),
                { kind: "block", type: "append_file" },
                ...(isServer ? [
                    { kind: "block" as const, type: "download_library_file" },
                    { kind: "block" as const, type: "extract_archive" },
                ] : []),
            ]
        },
        ...(isServer ? [{
            kind: "category" as const,
            name: "Configs",
            colour: "#e8913a",
            contents: [
                { kind: "block" as const, type: "download_server_config" },
                { kind: "block" as const, type: "get_config_value" },
            ]
        }] : []),
        ...(isGame ? [{
            kind: "category" as const,
            name: "Agent",
            colour: "#7566c2",
            contents: [
                { kind: "block" as const, type: "game_server_ip" },
                { kind: "block" as const, type: "game_server_port" },
                { kind: "block" as const, type: "game_server_address" },
                ...(options.operation === 'join' ? [{ kind: "block" as const, type: "server_join_link" }] : []),
            ]
        }] : []),
        ...(isServer && options.operation === 'query' ? [{
            kind: "category" as const,
            name: "Join Link",
            colour: "#7566c2",
            contents: [
                { kind: "block" as const, type: "http_request_json" },
                { kind: "block" as const, type: "json_text_body" },
                { kind: "block" as const, type: "json_text_at_path" },
                { kind: "block" as const, type: "discard_json" },
                { kind: "block" as const, type: "read_server_text" },
                { kind: "block" as const, type: "return_join_link" },
                { kind: "block" as const, type: "text_literal" },
            ]
        }] : []),
        {
            kind: "category",
            name: "Hex File",
            colour: "#6c5292",
            contents: [
                { kind: "block", type: "create_hex_file" },
                { kind: "block", type: "create_hex_file_dynamic" },
                { kind: "block", type: "hex_byte_length" },
                { kind: "block", type: "hex_section" },
                { kind: "block", type: "utf16le_encode" },
                { kind: "block", type: "ansi_encode" }
            ]
        },
        {
            kind: "category",
            name: "Signing",
            colour: "#168978",
            contents: [{ kind: "block", type: "sha1_prefix" }, { kind: "block", type: "hex_to_bytes" }]
        },
        {
            kind: "category",
            name: "Folder",
            colour: "#3da882",
            contents: [
                { kind: "block", type: "create_folder" },
                { kind: "block", type: "remove_folder" },
                { kind: "block", type: "copy_folder" },
                { kind: "block", type: "move_folder" }
            ]
        },
        {
            kind: "category",
            name: "Registry",
            colour: "#e05252",
            contents: [
                { kind: "block", type: "edit_registry" },
                { kind: "block", type: "delete_registry" }
            ]
        },
        {
            kind: "category",
            name: isServer ? "Vars" : "Variables",
            colour: "#4fb6d8",
            contents: variablesContents
        },
        {
            kind: "category",
            name: "Math",
            colour: "#4772ad",
            contents: [
                { kind: "block", type: "number_value" },
                { kind: "block", type: "bigint_value" },
                { kind: "block", type: "to_bigint" },
                { kind: "block", type: "bigint_as_uint_n" },
                { kind: "block", type: "bigint_operation" },
                { kind: "block", type: "number_to_string" },
            ]
        },
        {
            kind: "category",
            name: "Control",
            colour: "#7d6aaf",
            contents: [{ kind: "block", type: "for_index" }, { kind: "block", type: "assert_text_length" }]
        },
        {
            kind: "category",
            name: "Custom Vars",
            colour: "#c96a1a",
            contents: [
                { kind: "block", type: "set_variable" },
                { kind: "block", type: "assign_variable" },
                { kind: "block", type: "get_variable" }
            ]
        },
        {
            kind: "category",
            name: "Text",
            colour: "#d7c768",
            contents: [
                // { kind: "block", type: "text_literal" },
                { kind: "block", type: "text_compose" },
                { kind: "block", type: "text_length_value" },
                { kind: "block", type: "text_if_equal" },
                { kind: "block", type: "text_replace_pattern" },
                { kind: "block", type: "text_char_code" },
                { kind: "block", type: "text_uppercase" },
                { kind: "block", type: "text_lowercase" },
                { kind: "block", type: "text_pad_start" },
                { kind: "block", type: "text_pad_end" }
            ]
        },
    ];

    if (isGame && (options.operation === 'join' || options.operation === 'play')) {
        const variables = contents.find(category => 'name' in category && category.name === (isServer ? 'Vars' : 'Variables'));
        if (variables && 'contents' in variables && Array.isArray(variables.contents)) {
            variables.contents.push({ kind: 'block', type: 'get_variable' }, { kind: 'block', type: 'assign_variable' });
        }
        const joinCategories = contents.filter((category) => 'name' in category && ['Run', 'Agent', 'Vars', 'Variables'].includes(category.name));
        contents.splice(0, contents.length, ...joinCategories);
    }
    if (isGame && options.operation === 'prePlay') {
        const preparation = contents.filter(category => !('name' in category) || !['Run', 'Agent', 'Configs'].includes(category.name));
        contents.splice(0, contents.length, ...preparation);
    }

    const toolbox: Blockly.utils.toolbox.ToolboxDefinition = {
        kind: "categoryToolbox",
        contents: options.customVars === false
            ? contents.filter((item) => !('name' in item) || item.name !== 'Custom Vars')
            : contents,
    };
    bindServerToolboxContext(toolbox, options);
    return toolbox;
};

export const createPackageToolboxConfig = (): Blockly.utils.toolbox.ToolboxDefinition => {
    const contents: Blockly.utils.toolbox.ToolboxItemInfo[] = [
        {
            kind: "category",
            name: "Install",
            colour: "#c87941",
            contents: [
                { kind: "block", type: "run_installer" },
                { kind: "block", type: "installer_arg" },
                { kind: "block", type: "installer_arg_string" },
                { kind: "block", type: "extract_archive" },
            ]
        },
        {
            kind: "category",
            name: "Variables",
            colour: "#4fb6d8",
            contents: [
                { kind: "block", type: "package_file_variable" },
                { kind: "block", type: "package_location_variable" },
            ]
        },
        {
            kind: "category",
            name: "Text",
            colour: "#d7c768",
            contents: [
                { kind: "block", type: "text_compose" }
            ]
        }
    ];

    return { kind: "categoryToolbox", contents };
};

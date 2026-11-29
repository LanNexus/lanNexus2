type ScriptOperation = 'install' | 'uninstall' | 'play' | 'join' | 'stop' | 'query';

type Compiler = {
	generateHeadlessCode: (
		state: Record<string, unknown>,
		context?: {
			serverConfigs?: { name: string; url: string }[];
			serverConfigFields?: { key: string }[];
			serverLibraryFiles?: { id: number; name: string; originalFilename: string }[];
		},
		operation?: ScriptOperation,
	) => string;
	getHeadlessBlockCatalog: (editorType: 'game' | 'server', operation?: ScriptOperation) => unknown;
};

function compiler(): Compiler {
	return require('../../../../client/src/blocky/workspace') as Compiler;
}

export function validateWorkspaceOperation(state: unknown, operation?: ScriptOperation): void {
	const validator = require('../../../../client/src/blocky/operation-context') as {
		validateWorkspaceOperation: (state: unknown, operation?: ScriptOperation) => void;
	};
	validator.validateWorkspaceOperation(state, operation);
}

export const generateHeadlessCode: Compiler['generateHeadlessCode'] = (...args) => compiler().generateHeadlessCode(...args);
export const getHeadlessBlockCatalog: Compiler['getHeadlessBlockCatalog'] = (...args) => compiler().getHeadlessBlockCatalog(...args);

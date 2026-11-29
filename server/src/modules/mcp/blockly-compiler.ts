type Compiler = {
	generateHeadlessCode: (
		state: Record<string, unknown>,
		context?: {
			serverConfigs?: { name: string; url: string }[];
			serverConfigFields?: { key: string }[];
			serverLibraryFiles?: { id: number; name: string; originalFilename: string }[];
		},
	) => string;
	getHeadlessBlockCatalog: (editorType: 'game' | 'server') => unknown;
};

function compiler(): Compiler {
	return require('../../../../client/src/blocky/workspace') as Compiler;
}

export const generateHeadlessCode: Compiler['generateHeadlessCode'] = (...args) => compiler().generateHeadlessCode(...args);
export const getHeadlessBlockCatalog: Compiler['getHeadlessBlockCatalog'] = (...args) => compiler().getHeadlessBlockCatalog(...args);

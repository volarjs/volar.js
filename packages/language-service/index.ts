export * from '@volar/language-core';
export { mergeWorkspaceEdits } from './lib/features/provideRenameEdits';
export * from './lib/languageService';
export * from './lib/types';
export { stringToSnapshot } from './lib/utils/common';
export {
	type DocumentsAndMap,
	getGeneratedPositions,
	getGeneratedRanges,
	getSourcePosition,
	getSourceRange,
} from './lib/utils/featureWorkers';
export * from './lib/utils/transform';
export * from './lib/utils/uriMap';

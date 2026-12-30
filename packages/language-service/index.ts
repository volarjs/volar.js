export * from '@volar/language-core';
export { mergeWorkspaceEdits } from './lib/features/provideRenameEdits';
export { mergeWorkspaceDiagnostics } from './lib/features/provideWorkspaceDiagnostics';
export * from './lib/languageService';
export * from './lib/types';
export * from './lib/utils/embeddedDocumentUri';
export {
	getGeneratedPositions,
	getGeneratedRanges,
	getSourceEditRange,
	getSourcePosition,
	getSourceRange,
} from './lib/utils/featureWorkers';
export { getFileName } from './lib/utils/fileName';
export * from './lib/utils/transform';
export * from './lib/utils/uriMap';

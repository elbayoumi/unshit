import type { Detector } from '../contracts.js';
import { duplicateBlockDetector } from './clones.js';
import {
  cssDesignDriftDetector,
  cssDuplicateSelectorDetector,
  cssNoImportantDetector,
  cssUndefinedTokenDetector,
} from './css.js';
import { dbQueryInLoopDetector } from './db-query-in-loop.js';
import { unusedExportDetector, unusedTypeExportDetector } from './dead-exports.js';
import { unlistedDependencyDetector, unusedDependencyDetector } from './deps.js';
import { unusedFileDetector } from './unused-file.js';
import { godFileDetector } from './god-file.js';
import { importCycleDetector, layerViolationDetector } from './arch.js';
import { dartHygieneDetector, pythonBareExceptDetector, rustNoUnwrapDetector } from './polyglot.js';
import { STRUCTURE_DETECTORS } from './structure.js';
import {
  magicTimerDetector,
  noDoubleCastDetector,
  noExplicitAnyDetector,
  noInlineI18nTernaryDetector,
  redundantCatchDetector,
} from './ts-ast.js';
import { expressRouterParentParamDetector } from './express-router-parent-param.js';
import { highComplexityDetector } from './complexity.js';

export const BUILTIN_DETECTORS: Detector[] = [
  importCycleDetector,
  layerViolationDetector,
  ...STRUCTURE_DETECTORS,
  noExplicitAnyDetector,
  noDoubleCastDetector,
  noInlineI18nTernaryDetector,
  magicTimerDetector,
  redundantCatchDetector,
  highComplexityDetector,
  cssNoImportantDetector,
  cssDuplicateSelectorDetector,
  cssDesignDriftDetector,
  cssUndefinedTokenDetector,
  godFileDetector,
  duplicateBlockDetector,
  unusedExportDetector,
  unusedTypeExportDetector,
  unusedDependencyDetector,
  unlistedDependencyDetector,
  unusedFileDetector,
  rustNoUnwrapDetector,
  dartHygieneDetector,
  pythonBareExceptDetector,
  dbQueryInLoopDetector,
  expressRouterParentParamDetector,
];

export type {
  Candidate,
  FieldConflict,
  Gender,
  Person,
  Relation,
  RelationKind,
  SameAsLink,
  VirtualPerson,
  VirtualRelation,
  VirtualTree,
} from './types.js';

export { DSU } from './dsu.js';

export {
  blockingKeys,
  buildBlockIndex,
  candidateIdsFor,
  countBlockedPairs,
  surnameOf,
} from './blocking.js';
export type { BlockIndex } from './blocking.js';

export { buildNeighborMap } from './neighbors.js';
export type { Neighbors } from './neighbors.js';

export { jaccard, levenshtein, nameSimilarity, relationEvidence, scorePair } from './scoring.js';
export type { RelationEvidence, RelationMatch, ScoreResult } from './scoring.js';

export { findCandidates, findCandidatesFor } from './matcher.js';
export type { MatchInput } from './matcher.js';

export { projectVirtualTree } from './projection.js';
export { checkGenerationConsistency } from './validation.js';
export type { GenerationViolation } from './validation.js';

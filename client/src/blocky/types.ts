/**
 * Shared types for the Blocky block catalog.
 */

/** Which editor a toolbox is being built for. */
export type EditorType = 'game' | 'server' | 'both';

/** A downloadable server config file. */
export interface ServerConfig {
  /** Human-readable config name shown in the dropdown. */
  name: string;
  /** Download URL passed to the runtime. */
  url: string;
}

/** A single validation problem found by validateBlocks(). */
export interface BlockValidationIssue {
  /** ID of the block with the problem. */
  blockId: string;
  /** Type key of the block with the problem. */
  blockType: string;
  /** Name of the offending input, when applicable. */
  inputName: string;
  /** Human-readable description. */
  message: string;
}

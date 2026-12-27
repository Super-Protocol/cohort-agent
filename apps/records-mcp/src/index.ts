/**
 * What a composition root needs from the records server.
 *
 * `records-mcp` is an application, not a library; this barrel exists so that the
 * end-to-end suite of `apps/node` can stand a whole node up in one process — gate,
 * node and records server, as the containers of one Pod — and drive the real
 * agent through the real MCP transport (SUP-1248 acceptance).
 */

export { AppModule as RecordsMcpModule } from './app.module.js';
export { loadRecordsConfig, RECORDS_CONFIG, type RecordsConfig, RecordsConfigError } from './config.js';
export { createRecordsServer, SERVER_NAME, TOOL_NAMES, type ToolName } from './mcp/records-server.js';
export { type Dataset, type DatasetDescriptor, DatasetError, loadDataset, type Note } from './records/corpus.js';
export { DatasetProvider } from './records/dataset.provider.js';
export {
  type CandidateResult,
  DEFAULT_LIMIT,
  listCohortCandidates,
  MAX_LIMIT,
  type NoteMatch,
  readNote,
  type SearchResult,
  searchNotes,
} from './records/search.js';

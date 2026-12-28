import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';

import type { Dataset } from '../records/corpus.js';
import { DEFAULT_LIMIT, listCohortCandidates, MAX_LIMIT, readNote, searchNotes } from '../records/search.js';

/** The tool names architecture 5.3 names, in the order it names them. */
export const TOOL_NAMES = ['search_notes', 'read_note', 'list_cohort_candidates'] as const;
export type ToolName = (typeof TOOL_NAMES)[number];

export const SERVER_NAME = 'cohort-agent-records';

/**
 * The MCP server over one organization's notes.
 *
 * Three tools, all read-only, all annotated `readOnlyHint` — there is no write
 * path to a record in this application at all, and the annotation says so to a
 * client that inspects the server rather than trusting the documentation.
 *
 * The server is present in every deployment and **inert where the pack carries no
 * dataset** (architecture 1.1): the image is the same everywhere, so the tools
 * are advertised either way and a call refuses with `isError` rather than the
 * tool list differing between nodes — which would make one deployment's digest
 * mean something different from another's.
 */
export function createRecordsServer(dataset: Dataset | null, version = '0.0.0'): McpServer {
  const server = new McpServer(
    { name: SERVER_NAME, version },
    {
      capabilities: { tools: {} },
      instructions: [
        'Read-only access to this organization’s clinical notes. The notes are synthetic.',
        'Nothing read through these tools may leave the perimeter: the only outward-facing',
        'output of this node is a typed CohortResult through the egress gateway.',
      ].join(' '),
    },
  );

  const readOnly = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };

  server.registerTool(
    'search_notes',
    {
      title: 'Search notes',
      description:
        'Every line of every note that contains one of the given terms, case-insensitively, with the note reference and the line it matched on. Ordered by note reference, so two runs over the same corpus answer identically.',
      inputSchema: {
        terms: z.array(z.string().min(1)).min(1).max(32).describe('Substrings to look for, case-insensitive.'),
        limit: z
          .int()
          .min(1)
          .max(MAX_LIMIT)
          .optional()
          .describe(`Maximum matches to return (default ${DEFAULT_LIMIT}).`),
      },
      annotations: readOnly,
    },
    async ({ terms, limit }) => answer(dataset, (loaded) => searchNotes(loaded, terms, limit ?? DEFAULT_LIMIT)),
  );

  server.registerTool(
    'read_note',
    {
      title: 'Read one note',
      description: 'One note in full, by its record reference. The only tool that returns a whole record.',
      inputSchema: {
        noteId: z.string().min(1).describe('Record reference, as search_notes reports it.'),
      },
      annotations: readOnly,
    },
    async ({ noteId }) =>
      answer(dataset, (loaded) => {
        const note = readNote(loaded, noteId);
        if (note === undefined) return { noteId, found: false as const };
        return { noteId, found: true as const, text: note.text };
      }),
  );

  server.registerTool(
    'list_cohort_candidates',
    {
      title: 'List candidate notes',
      description:
        'The notes that mention at least one of the given terms, with the terms each matched and the size of the whole corpus. The narrowing step before any note is read; `noteCount` is what coverage is reported against. An empty term list narrows by nothing and answers with every note, for a caller that has nothing to narrow by.',
      inputSchema: {
        terms: z
          .array(z.string().min(1))
          .max(32)
          .describe('Substrings any candidate must mention. Empty narrows by nothing: every note.'),
        limit: z
          .int()
          .min(1)
          .max(MAX_LIMIT)
          .optional()
          .describe(`Maximum candidates to return (default ${DEFAULT_LIMIT}).`),
      },
      annotations: readOnly,
    },
    async ({ terms, limit }) =>
      answer(dataset, (loaded) => listCohortCandidates(loaded, terms, limit ?? DEFAULT_LIMIT)),
  );

  return server;
}

/** Every tool answers the same way: JSON in one text part, or a refusal. */
function answer(
  dataset: Dataset | null,
  compute: (dataset: Dataset) => unknown,
): { content: [{ type: 'text'; text: string }]; isError?: true } {
  if (dataset === null) {
    return {
      content: [
        {
          type: 'text',
          text: 'this deployment carries no dataset: the organization pack declares no dataset pointer',
        },
      ],
      isError: true,
    };
  }
  return { content: [{ type: 'text', text: JSON.stringify(compute(dataset)) }] };
}

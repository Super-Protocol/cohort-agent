import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';

import { type Dataset, listDatasets } from '../records/corpus.js';
import { DEFAULT_LIMIT, listCohortCandidates, MAX_LIMIT, readNote, searchNotes } from '../records/search.js';

/**
 * The tool names architecture 5.3 names, in the order it names them, and the one
 * ADR-010 §5.3 adds.
 *
 * `list_datasets` is last because it is the newest and because the order is a
 * published fact: the standards table reads the tool list off a live
 * `initialize` and a reordering would move what a reader sees under `mcp`
 * (ADR-010 §9). It is spelled in this server's own snake_case — the ADR writes it
 * `records.listDatasets`, which is the call and not the tool name.
 */
export const TOOL_NAMES = ['search_notes', 'read_note', 'list_cohort_candidates', 'list_datasets'] as const;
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
export function createRecordsServer(
  dataset: Dataset | null,
  version = '0.0.0',
  corpusRoot: string | null = null,
): McpServer {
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

  server.registerTool(
    'list_datasets',
    {
      title: 'List the datasets in this image',
      description:
        'Every dataset of notes this image carries, by reference, with how many notes it holds and which corpus version generated them. Which one this deployment serves is its pack’s choice and is reported as `bound`. Listing is not reading: no note is returned, and a dataset listed here is still only readable through the other three tools once it is bound.',
      inputSchema: {},
      annotations: readOnly,
    },
    async () => {
      // Not routed through `answer`: a deployment with no dataset bound still has
      // a corpus to list, and that is the whole point of this tool — the console
      // asks it in order to bind one. An inert server answering "no dataset" here
      // would make the screen that binds a dataset unusable on exactly the
      // deployment that has none.
      if (corpusRoot === null) {
        return {
          content: [{ type: 'text' as const, text: JSON.stringify({ bound: boundId(dataset), datasets: [] }) }],
        };
      }
      const listed = listDatasets(corpusRoot);
      return {
        content: [
          {
            type: 'text' as const,
            text: JSON.stringify({
              bound: boundId(dataset),
              datasets: listed.datasets.map((descriptor) => ({
                datasetId: descriptor.datasetId,
                organization: descriptor.organization,
                synthetic: descriptor.synthetic,
                noteCount: descriptor.noteCount,
                corpusVersion: descriptor.corpusVersion,
              })),
              // Named rather than dropped: a descriptor this server could not read
              // is a fact about the image, and a console that showed a short list
              // with no reason would leave an operator looking for a dataset that
              // is there.
              ...(listed.skipped.length === 0 ? {} : { skipped: listed.skipped }),
            }),
          },
        ],
      };
    },
  );

  return server;
}

/** The dataset this deployment serves notes from, or `null` where it serves none. */
function boundId(dataset: Dataset | null): string | null {
  return dataset === null ? null : dataset.descriptor.datasetId;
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

import type { Meta, StoryObj } from '@storybook/nextjs-vite';
import { expect } from 'storybook/test';
import { operator } from '../../copy/operator';
import {
  datasets,
  editableBy,
  laboratoryDatasets,
  officer,
  operatorIdentity,
  recordsServer,
  staleAuthRefusal,
  uncheckableDataset,
  viewer,
} from '../../fixtures/operator';
import { expectNothingCropped } from '../../test/narrow';
import { Stage } from '../../test/stage';
import { SourcesPage } from './SourcesPage';

/**
 * Where the records come from, and the one thing on the screen that is a choice.
 *
 * The records server is a container of this deployment's own Pod: it is **not a
 * setting**, and what the card names is what that server says it is and which
 * tools it advertises — the node serves no URL for it, and a console that printed
 * one would be printing something it made up. What an operator binds is the
 * *dataset*.
 *
 * `declaredInBoundary` is rendered as the **reason a row cannot be bound** and not
 * as a hidden row: an operator who cannot find the dataset they were told to bind
 * is owed *this one exists and your boundary does not declare it* rather than an
 * empty list. The refusal that follows from trying anyway is the node's 422, and
 * `Uncheckable` is what it reads as.
 *
 * It is also the **only** rule the screen applies, because the node's apply
 * applies no other: `Laboratory` and `LaboratoryAfterBindingTheNotes` are the two
 * halves of SUP-1425 — the reader a laboratory's own dataset has, and the way
 * back to it from the one the records server serves.
 */
const meta = {
  title: 'Operator console/Data sources',
  component: SourcesPage,
  parameters: {
    layout: 'fullscreen',
    review: {
      order: [
        'Datasets',
        'Chosen',
        'Laboratory',
        'LaboratoryAfterBindingTheNotes',
        'Applied',
        'Uncheckable',
        'StaleGeneration',
        'StaleAuth',
        'NoServer',
        'ListUnreachable',
        'AsViewer',
        'ReadOnlyDeployment',
        'Unreachable',
      ],
    },
    docs: {
      description: {
        component:
          'A dataset the signed entity set does not declare cannot be bound: the engine would have nothing to evaluate a request against. Declaring it is a boundary change, which is an officer’s — and both the card and the node’s own refusal say so.',
      },
    },
  },
  args: {
    identity: operatorIdentity,
    editableBy,
    bound: 'clinic-records',
    datasets,
    server: recordsServer,
    boundaryHref: '/console',
  },
} satisfies Meta<typeof SourcesPage>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Datasets: Story = {
  render: (args) => (
    <Stage>
      <SourcesPage {...args} />
    </Stage>
  ),
  play: async (context) => {
    await expect(context.canvas.getByText(operator.sources.undeclaredNote)).toBeInTheDocument();
    await expect(context.canvas.getByText(operator.sources.bound)).toBeInTheDocument();
    await expectNothingCropped({ ...context, scrolls: ['main'] });
  },
};

/** A dataset chosen, with the reason the node records above the apply. */
export const Chosen: Story = {
  args: { selected: 'clinic-records-2025', state: { reason: 'the 2025 cohort' } },
  render: (args) => (
    <Stage>
      <SourcesPage {...args} />
    </Stage>
  ),
  play: async ({ canvas }) => {
    await expect(canvas.getByRole('button', { name: operator.sources.bind })).toBeEnabled();
  },
};

/** 200: what is bound is what the node now runs under, with the receipt. */
export const Applied: Story = {
  args: { state: { stage: 'signed', generation: 6, receiptSpanId: '0c92af41b37e5d68' } },
  render: (args) => (
    <Stage>
      <SourcesPage {...args} />
    </Stage>
  ),
  play: async ({ canvas }) => {
    await expect(canvas.getByText(/This change is receipt /)).toBeInTheDocument();
  },
};

/**
 * 422 on a dataset the signed entity set does not declare.
 *
 * Rendered as *your officer has not declared this*, with the node's own sentence
 * and the field under it — and not as something having gone wrong. The choice is
 * kept, because the person is about to go and ask their officer about that very
 * row.
 */
export const Uncheckable: Story = {
  args: {
    selected: 'clinic-records-2025',
    state: { stage: 'refused', reason: 'the 2025 cohort', refusal: uncheckableDataset },
  },
  render: (args) => (
    <Stage>
      <SourcesPage {...args} />
    </Stage>
  ),
  play: async ({ canvas }) => {
    await expect(canvas.getByText(operator.settings.uncheckableTitle)).toBeInTheDocument();
    await expect(canvas.getByText('datasetId')).toBeInTheDocument();
  },
};

/** 409: the shared generation counter moved under this screen. */
export const StaleGeneration: Story = {
  args: {
    selected: 'clinic-records-2025',
    state: { stage: 'refused', reason: 'the 2025 cohort', refusal: { kind: 'stale' } },
  },
  render: (args) => (
    <Stage>
      <SourcesPage {...args} />
    </Stage>
  ),
  play: async ({ canvas }) => {
    await expect(canvas.getByText(operator.settings.staleTitle)).toBeInTheDocument();
  },
};

/**
 * 403 `stale-auth`, or a dashboard session that has gone (401).
 *
 * Both are an **answer** with the same remedy, and neither is *the node did not
 * sign it*: nothing was applied and the choice is kept for the apply after the
 * sign-in.
 */
export const StaleAuth: Story = {
  args: {
    selected: 'clinic-records-2025',
    state: { stage: 'refused', reason: 'the 2025 cohort', refusal: staleAuthRefusal },
  },
  render: (args) => (
    <Stage>
      <SourcesPage {...args} />
    </Stage>
  ),
  play: async ({ canvas }) => {
    await expect(canvas.getByText(operator.settings.staleAuthTitle)).toBeInTheDocument();
    await expect(canvas.queryByText(operator.settings.failedNote)).toBeNull();
  },
};

/**
 * The list read did not answer, for somebody whose role reads it.
 *
 * A different screen from `AsViewer`, and that is the point: the node tells the
 * two apart, so the page must not tell an operator that their own list "is an
 * operator's" (CTO review of PR #110).
 */
export const ListUnreachable: Story = {
  args: { listed: false, datasets: [] },
  render: (args) => (
    <Stage>
      <SourcesPage {...args} />
    </Stage>
  ),
  play: async ({ canvas }) => {
    await expect(canvas.getByText(operator.sources.unreachable)).toBeInTheDocument();
    await expect(canvas.queryByText(/The dataset list is read by asking/)).toBeNull();
    // What is bound still comes off the settings document.
    await expect(canvas.getByText('clinic-records')).toBeInTheDocument();
  },
};

/** `available: false` — this Pod runs no records server to ask. */
export const NoServer: Story = {
  args: { available: false, datasets: [], bound: null, server: undefined },
  render: (args) => (
    <Stage>
      <SourcesPage {...args} />
    </Stage>
  ),
  play: async ({ canvas }) => {
    await expect(canvas.getByText(operator.sources.noServer)).toBeInTheDocument();
    await expect(canvas.getByText(operator.sources.boundNone)).toBeInTheDocument();
  },
};

/**
 * A viewer: what is bound, and whose the list is.
 *
 * The one read on this surface above a role (ADR-010 appendix). What is bound is
 * still on the page, because that is on the settings document every role may
 * read — and the sentence names the role they actually have, which is the half
 * that tells them what to do about it.
 */
export const AsViewer: Story = {
  args: { identity: viewer, listed: false, datasets: [] },
  render: (args) => (
    <Stage>
      <SourcesPage {...args} />
    </Stage>
  ),
  play: async ({ canvas }) => {
    await expect(canvas.getByText(/The dataset list is read by asking/)).toBeInTheDocument();
    await expect(canvas.getByText('clinic-records')).toBeInTheDocument();
  },
};

/** `editable: false` — a pack with no identity provider applies nothing. */
export const ReadOnlyDeployment: Story = {
  args: { identity: officer, editable: false },
  render: (args) => (
    <Stage>
      <SourcesPage {...args} />
    </Stage>
  ),
  play: async ({ canvas }) => {
    await expect(canvas.getByText(operator.settings.readOnlyTitle)).toBeInTheDocument();
    await expect(canvas.queryByRole('button', { name: operator.sources.choose })).toBeNull();
  },
};

/** The server is there and answered with nothing, which binds nothing new. */
export const Unreachable: Story = {
  args: { datasets: [] },
  render: (args) => (
    <Stage>
      <SourcesPage {...args} />
    </Stage>
  ),
  play: async ({ canvas }) => {
    await expect(canvas.getByText(operator.sources.unreachable)).toBeInTheDocument();
  },
};

/**
 * A laboratory, which is how all three of them ship.
 *
 * Its own dataset is bound and the records server does not list it — because a
 * pseudonymous identifier set is read by the PSI party inside the perimeter and
 * MCP serves notes (SUP-1246). The row says the reader it has rather than the
 * absence of the other one, and the count beside it is the set's size, which is
 * public in every candidate protocol. `lab-a-aliquots` is the state that really
 * is held by nobody, and it still offers the bind.
 */
export const Laboratory: Story = {
  args: { bound: 'lab-a-assays', datasets: laboratoryDatasets },
  render: (args) => (
    <Stage>
      <SourcesPage {...args} />
    </Stage>
  ),
  play: async (context) => {
    const { canvas } = context;
    await expect(canvas.getByText(operator.sources.identifierSet)).toBeInTheDocument();
    await expect(canvas.getByText(operator.sources.identifierSetNote)).toBeInTheDocument();
    await expect(canvas.getByText('900')).toBeInTheDocument();
    // The one row neither reader holds keeps the words for that state.
    await expect(canvas.getByText(operator.sources.declaredNotServed)).toBeInTheDocument();
    await expectNothingCropped({ ...context, scrolls: ['main'] });
  },
};

/**
 * The same laboratory after an operator bound the dataset the records server does
 * serve — the state SUP-1383 left Laboratory A in.
 *
 * Every declared row offers the bind, so the binding this deployment shipped with
 * is one click away. Before the fix this screen drew no choice control at all and
 * the only remaining one was *Bind no dataset*, while the node accepted the very
 * apply the screen refused to offer.
 */
export const LaboratoryAfterBindingTheNotes: Story = {
  args: {
    bound: 'clinic-records',
    datasets: laboratoryDatasets.map((dataset) =>
      dataset.datasetId === 'clinic-records' ? { ...dataset, bound: true } : { ...dataset, bound: false },
    ),
  },
  render: (args) => (
    <Stage>
      <SourcesPage {...args} />
    </Stage>
  ),
  play: async ({ canvas }) => {
    // One per declared row that is not the bound one: the identifier set and the
    // dataset nobody holds. The way back is on the screen.
    await expect(canvas.getAllByRole('button', { name: operator.sources.choose })).toHaveLength(2);
  },
};

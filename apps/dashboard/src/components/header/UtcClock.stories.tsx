import type { Meta, StoryObj } from '@storybook/nextjs-vite';
import { FROZEN_NOW, SESSION_START } from '@/fixtures/session';
import { UtcClock } from './UtcClock';

const meta = {
  title: 'Header/UtcClock',
  component: UtcClock,
  args: { startedAt: SESSION_START, now: FROZEN_NOW },
} satisfies Meta<typeof UtcClock>;

export default meta;
type Story = StoryObj<typeof meta>;

/** 1:30 in — the last second the header is on screen in the storyboard. */
export const AtOneThirty: Story = {};

export const AtStart: Story = {
  args: { now: new Date(SESSION_START) },
};

/** A run long enough for the elapsed counter to need an hours field. */
export const PastAnHour: Story = {
  args: { now: new Date('2026-12-27T15:05:12Z') },
};

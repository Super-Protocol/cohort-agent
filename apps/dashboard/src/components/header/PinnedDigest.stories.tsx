import type { Meta, StoryObj } from '@storybook/nextjs-vite';
import { pharma } from '@/fixtures/session';
import { PinnedDigest } from './PinnedDigest';

const meta = {
  title: 'Header/PinnedDigest',
  component: PinnedDigest,
  args: { name: 'Pharma', digest: pharma.evidenceDigest, cloudBuild: pharma.cloudBuild },
} satisfies Meta<typeof PinnedDigest>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};

/**
 * Q6 of the design document: the digest is keyed by (cloud build, listing version),
 * so with both recording clouds on the same build the two header values are equal.
 * The build is shown next to the digest for exactly that reason.
 */
export const DifferentCloudBuilds: Story = {
  render: () => (
    <div className="flex gap-8">
      <PinnedDigest name="Pharma" digest={pharma.evidenceDigest} cloudBuild="api build-523-release" />
      <PinnedDigest
        name="Clinic"
        digest="sha256:0c5e82a1b7d394f6018a2c5d7e0b4f93a6d1c8e205b7f3a941d6e082c5b7a4f1"
        cloudBuild="api build-519-release"
      />
    </div>
  ),
};

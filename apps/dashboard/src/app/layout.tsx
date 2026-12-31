import type { Metadata } from 'next';
import { guardConsolePath } from '@/server/console-gate';
import './globals.css';

export const metadata: Metadata = {
  title: 'Cohort Agent',
  description: 'Read-only view of this node’s session state and receipts.',
};

/**
 * The door is here (`src/server/console-gate.ts`, ADR-010 §1.5).
 *
 * In the root layout because it is the one component every page of this hostname
 * renders inside, so a screen added later is behind it without anybody having to
 * remember. A deployment whose pack names no identity provider passes straight
 * through, which is what keeps the read-only product of ADR-009 exactly as it was.
 */
export default async function RootLayout({ children }: { children: React.ReactNode }) {
  await guardConsolePath();

  return (
    <html lang="en" suppressHydrationWarning>
      <body className="min-h-dvh antialiased">{children}</body>
    </html>
  );
}

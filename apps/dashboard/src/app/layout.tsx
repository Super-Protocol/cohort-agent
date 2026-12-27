import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: 'Cohort Agent',
  description: 'Read-only view of this node’s session state and receipts.',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <body className="min-h-dvh antialiased">{children}</body>
    </html>
  );
}

import { LiveConsole } from '@/components/product/LiveConsole';

/** Every session this organization took part in, newest first as the node serves them. */
export default function SessionsPage() {
  return (
    <div className="h-dvh min-h-dvh">
      <LiveConsole view="sessions" />
    </div>
  );
}

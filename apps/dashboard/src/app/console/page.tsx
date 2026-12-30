import { LiveConsole } from '@/components/product/LiveConsole';

/** The boundary this organization signed, as a sentence and as Cedar. Read-only. */
export default function ConsolePage() {
  return (
    <div className="h-dvh min-h-dvh">
      <LiveConsole view="boundary" />
    </div>
  );
}

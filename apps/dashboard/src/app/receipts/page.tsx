import { LiveReceipts } from '@/components/product/LiveReceipts';

/** What an outsider can prove about this session once it is over. */
export default function ReceiptsPage() {
  return (
    <div className="h-dvh min-h-dvh">
      <LiveReceipts />
    </div>
  );
}

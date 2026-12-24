/** FullControlSheet — the question an action asks (`requireFullControl`): the card in a sheet, once for the whole app. */
import { Sheet } from './kit';
import FullControlCard from './FullControlCard';
import { useFullControlStore } from '@/stores/fullControlStore';

const FIT = ['fit'] as const;

export default function FullControlSheet() {
  const question = useFullControlStore((s) => s.question);
  const dismiss = useFullControlStore((s) => s.dismiss);
  return (
    <Sheet open={question !== null} onClose={dismiss} title={question?.purpose ?? 'Full control'} detents={FIT} testId="full-control-sheet">
      <FullControlCard />
    </Sheet>
  );
}

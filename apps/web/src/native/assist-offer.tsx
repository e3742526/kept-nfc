/**
 * The offer under a search that found nothing: ask the assistant instead. It looks through the
 * inventory by meaning and by type and fields (the Game type's minimum age, a power tool's
 * platform), which plain name search can't. Shown only online with the assistant on somewhere
 * (main.tsx `assistantOn`); one tap asks, in a new thread, with the search's words.
 */
import { Trans } from '@lingui/react/macro';
import { MessageSquare } from 'lucide-react';
import { Button } from '@/components/ui/button';

export function AssistOffer({ onAsk }: { onAsk: () => void }) {
  return (
    <div className="grid gap-2 rounded-xl border border-line bg-surface p-3">
      <p className="m-0 font-semibold">
        <Trans>Would you like an AI assist?</Trans>
      </p>
      <p className="m-0 text-small text-ink-2">
        <Trans>The assistant can look through your inventory for what you meant.</Trans>
      </p>
      <Button variant="primary" onPress={onAsk}>
        <MessageSquare size={18} aria-hidden />
        <Trans>Ask the assistant</Trans>
      </Button>
    </div>
  );
}

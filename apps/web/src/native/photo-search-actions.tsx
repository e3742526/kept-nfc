import { Trans } from '@lingui/react/macro';
import { Camera, ScanSearch } from 'lucide-react';
import { useId } from 'react';
import { Button } from '@/components/ui/button';
import { usePlatform } from './adapters';

export type VisualSearchIntent = {
  mode: 'text' | 'photo';
  text: string;
  locationId?: string;
};

export function PhotoSearchActions({
  online,
  showPhoto = true,
  onOpen,
}: {
  online: boolean;
  showPhoto?: boolean;
  onOpen: (mode: VisualSearchIntent['mode']) => void;
}) {
  const offlineReasonId = useId();
  const { visualSearch } = usePlatform();
  if (!visualSearch) return null;
  const unavailable = online ? undefined : offlineReasonId;
  return (
    <div className="flex flex-wrap gap-2">
      <Button
        variant="secondary"
        isDisabled={!online}
        aria-describedby={unavailable}
        onPress={() => onOpen('text')}
      >
        <ScanSearch size={16} aria-hidden />
        <Trans>Search by description</Trans>
      </Button>
      {showPhoto && (
        <Button
          variant="secondary"
          isDisabled={!online}
          aria-describedby={unavailable}
          onPress={() => onOpen('photo')}
        >
          <Camera size={16} aria-hidden />
          <Trans>Search with an image</Trans>
        </Button>
      )}
      {!online && (
        <span id={offlineReasonId} className="sr-only">
          <Trans>Photo search needs a connection.</Trans>
        </span>
      )}
    </div>
  );
}

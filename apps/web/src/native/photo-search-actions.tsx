import { Trans, useLingui } from '@lingui/react/macro';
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
  compact = false,
  locationName,
  onOpen,
}: {
  online: boolean;
  showPhoto?: boolean;
  compact?: boolean;
  locationName?: string;
  onOpen: (mode: VisualSearchIntent['mode']) => void;
}) {
  const { t } = useLingui();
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
        onPress={() => onOpen(compact ? 'photo' : 'text')}
      >
        <ScanSearch size={16} aria-hidden />
        <span className="min-w-0 wrap-anywhere">
          {compact ? (
            locationName ? (
              t`Photo search in ${locationName}`
            ) : (
              t`Photo search`
            )
          ) : (
            <Trans>Search by description</Trans>
          )}
        </span>
      </Button>
      {showPhoto && !compact && (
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

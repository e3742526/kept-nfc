import { DEVICE_LABEL_PREFIXES } from '@kept/shared';
import { Trans, useLingui } from '@lingui/react/macro';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { type LabelPrefix, LabelPrefixPicker } from '../prefix-picker';

export function PrintPrefixEditor({
  prefix,
  disabled,
  onSave,
}: {
  prefix: string;
  disabled: boolean;
  onSave: (prefix: LabelPrefix) => void;
}) {
  const { t } = useLingui();
  const [choice, setChoice] = useState<LabelPrefix>();
  const value = choice ?? DEVICE_LABEL_PREFIXES.find((allowed) => allowed === prefix) ?? null;
  return (
    <details className="text-small">
      <summary className="min-h-11 cursor-pointer py-2">
        <Trans>Change printed prefix</Trans>
      </summary>
      <div className="grid gap-2">
        <LabelPrefixPicker
          label={t`Printed prefix`}
          value={value}
          change={setChoice}
          disabled={disabled}
          description={t`Reprints keep the same QR code.`}
        />
        <Button
          variant="secondary"
          className="justify-self-start"
          isDisabled={disabled || !value || value === prefix}
          onPress={() => {
            if (value) onSave(value);
          }}
        >
          <Trans>Save prefix</Trans>
        </Button>
      </div>
    </details>
  );
}

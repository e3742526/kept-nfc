import { Trans, useLingui } from '@lingui/react/macro';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { TextField } from '@/components/ui/text-field';
import { PRINTED_PREFIX } from './store';

export function PrintPrefixEditor({
  prefix,
  disabled,
  onSave,
}: {
  prefix: string;
  disabled: boolean;
  onSave: (prefix: string) => void;
}) {
  const { t } = useLingui();
  const [value, setValue] = useState(prefix);
  return (
    <details className="text-small">
      <summary className="min-h-11 cursor-pointer py-2">
        <Trans>Change printed prefix</Trans>
      </summary>
      <div className="grid gap-2">
        <TextField
          label={t`Printed prefix`}
          description={t`Use 1–12 letters or numbers. Reprints keep the same QR code.`}
          value={value}
          onChange={(next) => setValue(next.toUpperCase())}
          inputProps={{ maxLength: 12, autoCapitalize: 'characters' }}
          isDisabled={disabled}
        />
        <Button
          variant="secondary"
          className="justify-self-start"
          isDisabled={disabled || value === prefix || !PRINTED_PREFIX.test(value)}
          onPress={() => onSave(value)}
        >
          <Trans>Save prefix</Trans>
        </Button>
      </div>
    </details>
  );
}

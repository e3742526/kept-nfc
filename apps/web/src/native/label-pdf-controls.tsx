import { Trans, useLingui } from '@lingui/react/macro';
import { Share } from 'lucide-react';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Select, SelectItem } from '@/components/ui/select';
import { useFormat } from '@/lib/format';
import type { LabelPdf } from './bridge';

type LabelSize = Pick<LabelPdf, 'widthMm' | 'heightMm'>;
type SizeOption = LabelSize & { id: string; inches?: readonly [number, number] };

const defaultSize: SizeOption = { id: '3x2in', widthMm: 76.2, heightMm: 50.8, inches: [3, 2] };
const sizes: SizeOption[] = [
  defaultSize,
  { id: '2x2in', widthMm: 50.8, heightMm: 50.8, inches: [2, 2] },
  { id: '2x1in', widthMm: 50.8, heightMm: 25.4, inches: [2, 1] },
  { id: '50x30mm', widthMm: 50, heightMm: 30 },
];

export function LabelPdfControls({
  disabled,
  onShare,
  onShareAndWrite,
}: {
  disabled: boolean;
  onShare: (size: LabelSize) => void;
  onShareAndWrite?: (size: LabelSize) => void;
}) {
  const { t } = useLingui();
  const fmt = useFormat();
  const [selected, setSelected] = useState(defaultSize.id);
  const size = sizes.find(({ id }) => id === selected) ?? defaultSize;
  return (
    <div className="grid w-full max-w-xs gap-2">
      <Select
        label={t`Label size`}
        items={sizes}
        selectedKey={size.id}
        isDisabled={disabled}
        onSelectionChange={(key) => {
          if (typeof key === 'string') setSelected(key);
        }}
      >
        {({ id, widthMm, heightMm, inches }) => {
          const a = fmt.num(inches?.[0] ?? widthMm);
          const b = fmt.num(inches?.[1] ?? heightMm);
          return <SelectItem id={id}>{inches ? t`${a} × ${b} in` : t`${a} × ${b} mm`}</SelectItem>;
        }}
      </Select>
      <Button
        variant="secondary"
        isDisabled={disabled}
        onPress={() => onShare({ widthMm: size.widthMm, heightMm: size.heightMm })}
      >
        <Share size={16} aria-hidden />
        <Trans>Share QR label PDF</Trans>
      </Button>
      {onShareAndWrite && (
        <Button
          variant="secondary"
          isDisabled={disabled}
          onPress={() => onShareAndWrite({ widthMm: size.widthMm, heightMm: size.heightMm })}
        >
          <Trans>Share QR and write NFC</Trans>
        </Button>
      )}
    </div>
  );
}

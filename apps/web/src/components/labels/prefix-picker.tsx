import { DEVICE_LABEL_PREFIXES } from '@kept/shared';
import { useLingui } from '@lingui/react/macro';
import { Select, SelectItem } from '@/components/ui/select';

export type LabelPrefix = (typeof DEVICE_LABEL_PREFIXES)[number];

export function LabelPrefixPicker({
  label,
  value,
  change,
  disabled = false,
  description,
}: {
  label: string;
  value: LabelPrefix | null;
  change: (value: LabelPrefix) => void;
  disabled?: boolean;
  description?: string;
}) {
  const { t } = useLingui();
  const purposes: Record<LabelPrefix, string> = {
    BIN: t`Bin`,
    ITM: t`Item`,
    LOC: t`Location`,
    SHF: t`Shelf`,
    CAB: t`Cabinet`,
    DRW: t`Drawer`,
    TMP: t`Temporary`,
    GEN: t`General`,
  };
  const items = DEVICE_LABEL_PREFIXES.map((prefix) => {
    const purpose = purposes[prefix];
    return { id: prefix, name: t`${prefix} — ${purpose}` };
  });
  return (
    <Select
      label={label}
      selectedKey={value}
      description={description}
      isDisabled={disabled}
      items={items}
      onSelectionChange={(key) => {
        const prefix = DEVICE_LABEL_PREFIXES.find((option) => option === key);
        if (prefix) change(prefix);
      }}
    >
      {(item) => <SelectItem id={item.id}>{item.name}</SelectItem>}
    </Select>
  );
}

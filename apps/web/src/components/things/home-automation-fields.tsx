import { HOME_AUTOMATION_PROTOCOLS } from '@kept/shared';
import { Select, SelectItem } from '@/components/ui/select';
import { TextField } from '@/components/ui/text-field';
import { useFieldLabel } from './names';

export type HomeAutomationDraft = {
  smart_home_protocols?: string[];
  smart_home_features?: string;
};

export function homeAutomationCustom(draft: HomeAutomationDraft): Record<string, unknown> {
  const { smart_home_protocols: protocols, smart_home_features: features } = draft;
  return {
    ...(protocols === undefined
      ? {}
      : { smart_home_protocols: protocols.length ? protocols : null }),
    ...(features === undefined ? {} : { smart_home_features: features.trim() || null }),
  };
}

const protocolOptions = HOME_AUTOMATION_PROTOCOLS.map((id) => ({ id }));

export function HomeAutomationFields({
  draft,
  onChange,
  disabled,
}: {
  draft: HomeAutomationDraft;
  onChange: (draft: HomeAutomationDraft) => void;
  disabled?: boolean;
}) {
  const fieldLabel = useFieldLabel();
  return (
    <>
      <Select
        label={fieldLabel({ label: null, labelKey: null, key: 'smart_home_protocols' })}
        items={protocolOptions}
        selectionMode="multiple"
        value={draft.smart_home_protocols ?? []}
        onChange={(keys) => onChange({ ...draft, smart_home_protocols: keys.map(String) })}
        isDisabled={disabled}
      >
        {(item) => <SelectItem id={item.id}>{item.id}</SelectItem>}
      </Select>
      <TextField
        label={fieldLabel({ label: null, labelKey: null, key: 'smart_home_features' })}
        value={draft.smart_home_features ?? ''}
        onChange={(features) => onChange({ ...draft, smart_home_features: features })}
        inputProps={{ dir: 'auto', maxLength: 2000 }}
        isDisabled={disabled}
      />
    </>
  );
}

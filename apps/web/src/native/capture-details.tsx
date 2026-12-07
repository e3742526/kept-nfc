import { AMOUNT_STRING, type DeviceItemLookup, normalize, type SnapType } from '@kept/shared';
import { plural } from '@lingui/core/macro';
import { Trans, useLingui } from '@lingui/react/macro';
import { Check } from 'lucide-react';
import { useState } from 'react';
import { Checkbox, TextArea, TextField as TextFieldPrimitive } from 'react-aria-components';
import type { ResolvedField } from '@/api/inventory/types';
import { Button } from '@/components/ui/button';
import { FieldError, inputClass, Label } from '@/components/ui/field';
import { TextField } from '@/components/ui/text-field';
import { safeHttpUrl } from '@/lib/safe-http-url';
import type { PhotoSuggestion } from './capture-ai';
import { equivalentCategory } from './category-picker';
import { nativeCustomPatch } from './custom-fields';

type Category = { id: string; name: string; colour: string | null };

/** One field the AI would fill on the Add form. A category without `tag` is created on accept. */
export type DetailRow = {
  key: string;
  value: string;
  /** What the field holds now, when accepting replaces it. */
  replaces?: string;
  /** Notes already have text: accepting adds a line. */
  appends?: true;
  source?: string;
} & (
  | { field: 'name' | 'quantity' | 'note' }
  | { field: 'type'; typeId: string }
  | { field: 'category'; tag?: Category }
  | { field: 'custom'; customKey: string; label: string; definition: ResolvedField }
);

export type DetailDraft = {
  name: string;
  quantity: string;
  note: string;
  tags: readonly string[];
};

/** The item the photos show most: seen in the most photos, the first on a tie. */
export function leadSuggestion(items: readonly PhotoSuggestion[]): PhotoSuggestion | undefined {
  return items.reduce<PhotoSuggestion | undefined>(
    (best, item) =>
      !best || (item.evidence?.length ?? 0) > (best.evidence?.length ?? 0) ? item : best,
    undefined,
  );
}

// Read the photo proposal's name. Whole names keep key rings, key cutters and Allen keys out.
export function suggestedPhotoType(item: PhotoSuggestion, types: readonly SnapType[]) {
  const name = normalize(item.name).replace(/[.!]+$/u, '');
  const physicalKey =
    /^(?:(?:a )?(?:set|pair|bunch) of )?(?:(?:brass|metal|silver|gold|spare|house|door|front|back|car|vehicle|ignition|apartment|mailbox|locker|padlock|cabinet|safe|skeleton|smart|remote) )*keys?(?: fobs?)?$/u;
  if (physicalKey.test(name) || /^مفتاح(?: (?:الباب|المنزل|السيارة|القفل))?$/u.test(name)) {
    return types.find(
      (type) => type.builtinKey === 'key' && !type.copiedFromId && !type.isContainer,
    );
  }
}

/**
 * What the AI reading would change on the Add form, one row per field: only values that differ
 * from what is there. A category matches an existing one by name (plural or not); one that matches
 * none is offered only when this phone can create it.
 */
export function detailRowsFor(
  item: PhotoSuggestion,
  draft: DetailDraft,
  known: readonly Category[],
  canCreate: boolean,
): DetailRow[] {
  const rows: DetailRow[] = [];
  const name = item.name.trim();
  if (name && normalize(name) !== normalize(draft.name)) {
    const current = draft.name.trim();
    rows.push({ key: 'name', field: 'name', value: name, ...(current && { replaces: current }) });
  }
  if (item.quantity && String(item.quantity) !== draft.quantity.trim()) {
    const current = draft.quantity.trim();
    rows.push({
      key: 'quantity',
      field: 'quantity',
      value: String(item.quantity),
      ...(current && { replaces: current }),
    });
  }
  const description = item.description?.trim();
  if (
    description &&
    normalize(description) !== normalize(name) &&
    !normalize(draft.note).includes(normalize(description))
  )
    rows.push({
      key: 'note',
      field: 'note',
      value: description,
      ...(draft.note.trim() && { appends: true as const }),
    });
  const seen = new Set<string>();
  for (const category of item.categories ?? []) {
    const value = category.trim();
    const tag = known.find((candidate) => equivalentCategory(candidate.name, value));
    const key = `category:${tag?.id ?? normalize(value)}`;
    if (!value || seen.has(key) || (tag && draft.tags.includes(tag.id)) || (!tag && !canCreate))
      continue;
    seen.add(key);
    rows.push({ key, field: 'category', value: tag?.name ?? value, ...(tag && { tag }) });
  }
  return rows;
}

export function lookupRows(
  facts: DeviceItemLookup['facts'],
  fields: readonly ResolvedField[],
  drafts: Record<string, unknown>,
  note: string,
): DetailRow[] {
  const rows: DetailRow[] = [];
  for (const fact of facts) {
    const field = fields.find(({ key }) => key === fact.field);
    if (
      field &&
      !field.secret &&
      !field.archivedAt &&
      Object.hasOwn(
        nativeCustomPatch(
          { fields: [field], custom: {}, moneyHidden: true },
          { [field.key]: fact.value },
        ).custom,
        field.key,
      )
    ) {
      const current = drafts[field.key];
      if (current != null && String(current) === fact.value) continue;
      rows.push({
        key: `online:field:${field.key}`,
        field: 'custom',
        customKey: field.key,
        label: field.label ?? fact.label,
        definition: field,
        value: fact.value,
        source: fact.source,
        ...(current != null && String(current) && { replaces: String(current) }),
      });
    } else {
      const value = `${fact.label}: ${fact.value}`;
      if (normalize(note).includes(normalize(value))) continue;
      rows.push({
        key: `online:note:${normalize(fact.label)}`,
        field: 'note',
        value,
        source: fact.source,
        ...(note.trim() && { appends: true as const }),
      });
    }
  }
  return rows;
}

/**
 * The AI's suggestions for the Add form, itemized by field: tick some and use them, or accept
 * them all. Nothing is saved until the item is.
 */
export function DetailSuggestions({
  rows,
  others,
  disabled,
  onApply,
  onDismiss,
  onReviewItems,
}: {
  rows: readonly DetailRow[];
  /** Other items the photos seem to show besides this one. */
  others: number;
  disabled: boolean;
  onApply: (rows: DetailRow[]) => void;
  onDismiss: () => void;
  onReviewItems?: () => void;
}) {
  const { t } = useLingui();
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  const [editing, setEditing] = useState<string>();
  const [edits, setEdits] = useState<Record<string, string>>({});
  const prepared = rows.map((row) => {
    const draft = edits[row.key];
    if (draft === undefined) return { row };
    const value = draft.trim();
    let error: string | undefined;
    if (row.field === 'quantity' && (!AMOUNT_STRING.test(value) || Number(value) <= 0))
      error = t`Enter a quantity greater than zero.`;
    else if (!value) error = t`Required`;
    else if (
      row.field === 'custom' &&
      !Object.hasOwn(
        nativeCustomPatch(
          { fields: [row.definition], custom: {}, moneyHidden: true },
          { [row.customKey]: value },
        ).custom,
        row.customKey,
      )
    )
      error = t`Check the custom fields before saving.`;
    return { row: { ...row, value }, error };
  });
  const chosen = prepared.filter(({ row }) => ticked.has(row.key));
  const selected = chosen.length;
  const labels = {
    name: t`Description`,
    type: t`Type`,
    quantity: t`Quantity`,
    note: t`Notes`,
    category: t`Category`,
  };

  return (
    <div className="kept-card grid gap-3">
      <h4 className="m-0 font-semibold">
        <Trans>Suggested details</Trans>
      </h4>
      {rows.length === 0 ? (
        <p role="status" className="m-0 text-small text-ink-2">
          <Trans>Nothing new to suggest.</Trans>
        </p>
      ) : (
        <ul className="m-0 grid list-none gap-1 p-0" aria-label={t`Suggestions`}>
          {prepared.map(({ row, error }) => {
            const current = row.replaces;
            const source = safeHttpUrl(row.source);
            const name =
              row.field === 'category' && !row.tag
                ? t`New category`
                : row.field === 'custom'
                  ? row.label
                  : labels[row.field];
            const canEdit = row.field !== 'type' && row.field !== 'category';
            const isEditing = editing === row.key;
            const onChange = (value: string) => {
              setEdits((previous) => ({ ...previous, [row.key]: value }));
              setTicked((previous) => new Set([...previous, row.key]));
            };
            return (
              <li key={row.key} className="grid gap-1">
                <div className="flex items-start justify-between gap-2">
                  <Checkbox
                    className="flex min-h-11 min-w-0 items-start gap-2 text-start"
                    isSelected={ticked.has(row.key)}
                    isDisabled={disabled}
                    onChange={(on) =>
                      setTicked((previous) => {
                        const next = new Set(previous);
                        if (on) next.add(row.key);
                        else next.delete(row.key);
                        return next;
                      })
                    }
                  >
                    {({ isSelected }) => (
                      <>
                        <span aria-hidden className="pt-0.5">
                          {isSelected ? '☑' : '☐'}
                        </span>
                        <span className="grid min-w-0 gap-0.5">
                          <span className="text-small text-ink-2">{name}</span>{' '}
                          <bdi className="break-words font-semibold">{row.value}</bdi>
                          {current && (
                            <span className="text-small text-ink-2">{t`Replaces: ${current}`}</span>
                          )}
                          {row.appends && (
                            <span className="text-small text-ink-2">
                              <Trans>Adds to notes</Trans>
                            </span>
                          )}
                        </span>
                      </>
                    )}
                  </Checkbox>
                  {canEdit && (
                    <Button
                      variant="ghost"
                      size="small"
                      className="min-h-11 shrink-0"
                      aria-label={isEditing ? t`Done` : t`Edit ${name}`}
                      aria-expanded={isEditing}
                      isDisabled={disabled}
                      onPress={() => setEditing(isEditing ? undefined : row.key)}
                    >
                      {isEditing ? <Trans>Done</Trans> : <Trans>Edit</Trans>}
                    </Button>
                  )}
                </div>
                {!isEditing && error && <p className="m-0 text-small text-danger">{error}</p>}
                {isEditing &&
                  (row.field === 'note' ? (
                    <TextFieldPrimitive
                      className="grid gap-1"
                      value={edits[row.key] ?? row.value}
                      onChange={onChange}
                      isDisabled={disabled}
                      isInvalid={!!error}
                    >
                      <Label>{name}</Label>
                      <TextArea
                        autoFocus
                        rows={3}
                        maxLength={500}
                        className={inputClass}
                        dir="auto"
                      />
                      <FieldError>{error}</FieldError>
                    </TextFieldPrimitive>
                  ) : (
                    <TextField
                      label={name}
                      value={edits[row.key] ?? row.value}
                      onChange={onChange}
                      autoFocus
                      isDisabled={disabled}
                      isInvalid={!!error}
                      errorMessage={error}
                      inputProps={{
                        dir: 'auto',
                        maxLength:
                          row.field === 'quantity' ? 17 : row.field === 'name' ? 200 : 2000,
                        inputMode:
                          row.field === 'quantity' ||
                          (row.field === 'custom' && row.definition.kind === 'number')
                            ? 'decimal'
                            : undefined,
                        // Enter on the suggestion input must not submit the enclosing item form.
                        onKeyDown: (event) => {
                          if (event.key === 'Enter' && !event.nativeEvent.isComposing)
                            event.preventDefault();
                        },
                      }}
                    />
                  ))}
                {source && (
                  <a
                    className="ms-5 block min-h-9 text-small text-ink underline"
                    href={source}
                    target="_blank"
                    rel="noreferrer"
                  >
                    {new URL(source).hostname}
                  </a>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {others > 0 && (
        <p className="m-0 text-small text-ink-2">
          {plural(others, {
            one: 'The photos may show # more item.',
            other: 'The photos may show # more items.',
          })}
        </p>
      )}
      {onReviewItems && (
        <Button variant="secondary" isDisabled={disabled} onPress={onReviewItems}>
          {others > 0 ? <Trans>Review multiple items</Trans> : <Trans>Review item</Trans>}
        </Button>
      )}
      <div className="flex flex-wrap gap-2">
        {rows.length > 0 && (
          <Button
            isDisabled={disabled || prepared.some(({ error }) => !!error)}
            onPress={() => onApply(prepared.map(({ row }) => row))}
          >
            <Check size={16} aria-hidden />
            <Trans>Accept all</Trans>
          </Button>
        )}
        {rows.length > 0 && (
          <Button
            variant="secondary"
            isDisabled={disabled || chosen.length === 0 || chosen.some(({ error }) => !!error)}
            onPress={() => onApply(chosen.map(({ row }) => row))}
          >
            {plural(selected, { one: 'Use # selected', other: 'Use # selected' })}
          </Button>
        )}
        <Button variant="ghost" isDisabled={disabled} onPress={onDismiss}>
          <Trans>Dismiss</Trans>
        </Button>
      </div>
    </div>
  );
}

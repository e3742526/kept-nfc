import { BOM_MAX_LINES, type BomLine, type BomResults, type BomStatus, can } from '@kept/shared';
import { Trans, useLingui } from '@lingui/react/macro';
import { useMutation } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { type FormEvent, useState } from 'react';
import { TextArea, TextField } from 'react-aria-components';
import { api } from '@/api/client';
import { inventoryPaths } from '@/api/inventory/paths';
import { useLocations } from '@/api/queries';
import { ErrorState, Notice, Page, Pill, Section } from '@/components/page';
import { type WishDraft, WishSheet } from '@/components/purchase-lists/forms';
import { Button } from '@/components/ui/button';
import { Description, inputClass, Label } from '@/components/ui/field';
import { Select, SelectItem } from '@/components/ui/select';
import { Tab, TabList, TabPanel, Tabs } from '@/components/ui/tabs';
import { toast } from '@/components/ui/toast';
import { addressOf } from '@/lib/address';
import { useFormat } from '@/lib/format';
import { useLocationName } from '@/lib/labels';
import { InstructionPlanPanel } from './instruction-plan';
import { parseBom } from './parse';

const ALL = 'all';
const STATUS_ORDER = ['covered', 'short', 'review', 'missing'] as const;
const TONES = { covered: 'ok', short: 'warn', review: 'info', missing: 'neutral' } as const;
type ParseError = Extract<ReturnType<typeof parseBom>, { error: string }>;
type LocationNames = ReadonlyMap<string, string>;

export function BomScreen() {
  const { t } = useLingui();
  return (
    <Page title={t`Check a BOM`} back="/search" wide>
      <Tabs>
        <TabList aria-label={t`Project checklist source`}>
          <Tab id="bom">
            <Trans>Paste a BOM</Trans>
          </Tab>
          <Tab id="instructions">
            <Trans>Project instructions</Trans>
          </Tab>
        </TabList>
        <TabPanel id="bom" shouldForceMount className="data-inert:hidden">
          <BomPanel />
        </TabPanel>
        <TabPanel id="instructions" shouldForceMount className="data-inert:hidden">
          <InstructionPlanPanel />
        </TabPanel>
      </Tabs>
    </Page>
  );
}

function BomPanel() {
  const { t } = useLingui();
  const { num } = useFormat();
  const locations = useLocations();
  const locationName = useLocationName();
  const [text, setText] = useState('');
  const [location, setLocation] = useState(ALL);
  const [parseError, setParseError] = useState<ParseError | null>(null);
  const [wish, setWish] = useState<WishDraft | null>(null);
  const writable = (locations.data ?? []).filter((item) => can(item.role, 'things.edit'));
  const wishLocation = writable.find((item) => item.id === location)?.id;
  const check = useMutation({
    networkMode: 'always',
    gcTime: 0,
    mutationFn: async ({ lines, locationId }: { lines: BomLine[]; locationId?: string }) => {
      const { rows } = await api.post<{ rows: BomResults }>(inventoryPaths.bomCheck, {
        lines,
        locationId,
      });
      return { lines, rows };
    },
  });
  const names = new Map((locations.data ?? []).map((loc) => [loc.id, locationName(loc)]));
  const options = [
    { id: ALL, name: t`All locations` },
    ...Array.from(names, ([id, name]) => ({ id, name })),
  ];

  const clearResult = () => {
    setParseError(null);
    check.reset();
  };
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const parsed = parseBom(text);
    if ('error' in parsed) {
      setParseError(parsed);
      return;
    }
    setParseError(null);
    check.mutate({ lines: parsed.lines, ...(location === ALL ? {} : { locationId: location }) });
  };
  const limit = num(BOM_MAX_LINES);
  const errorRow = parseError && 'row' in parseError ? num(parseError.row) : '';
  const errorText = parseError
    ? {
        empty: t`Paste at least one part to check.`,
        limit: t`Paste up to ${limit} rows at a time and keep descriptions brief.`,
        format: t`Check the column separators and quotation marks, then try again.`,
        item: t`Enter a part number or description of up to 400 characters in row ${errorRow}.`,
        quantity: t`Enter a positive quantity with up to three decimal places in row ${errorRow}.`,
      }[parseError.error]
    : null;

  return (
    <>
      <form
        onSubmit={submit}
        className="grid min-w-0 gap-4 rounded-xl border border-line bg-surface p-4 sm:p-5"
      >
        <TextField
          className="grid min-w-0 gap-2"
          value={text}
          onChange={(value) => {
            setText(value);
            clearResult();
          }}
          isDisabled={check.isPending}
          isInvalid={Boolean(parseError)}
        >
          <Label>
            <Trans>Bill of materials</Trans>
          </Label>
          <Description>
            <Trans>
              Paste rows from a spreadsheet, CSV, or a list with one part per line. Use part number,
              description, and quantity columns. Blank quantities count as one.
            </Trans>
          </Description>
          <TextArea
            rows={7}
            dir="auto"
            spellCheck={false}
            className={`${inputClass} w-full resize-y py-3 font-mono`}
            placeholder={t`Part Number,Description,Qty`}
          />
        </TextField>
        {errorText ? <Notice tone="danger">{errorText}</Notice> : null}
        <div className="flex flex-wrap items-end gap-3">
          <Select
            items={options}
            label={<Trans>Inventory location</Trans>}
            value={location}
            onChange={(id) => {
              setLocation(String(id ?? ALL));
              clearResult();
            }}
            isDisabled={check.isPending}
            className="w-full min-w-0 sm:max-w-72"
          >
            {(option) => (
              <SelectItem id={option.id} textValue={option.name}>
                {option.name}
              </SelectItem>
            )}
          </Select>
          <Button type="submit" isDisabled={check.isPending || !text.trim()}>
            {check.isPending ? <Trans>Checking inventory…</Trans> : <Trans>Check inventory</Trans>}
          </Button>
        </div>
      </form>
      {check.isError ? <ErrorState error={check.error} /> : null}
      {check.data ? (
        <Results {...check.data} names={names} {...(writable.length ? { onWish: setWish } : {})} />
      ) : null}
      {wish ? (
        <WishSheet
          draft={wish}
          {...(wishLocation ? { locationId: wishLocation } : {})}
          onClose={() => setWish(null)}
          onSaved={() => toast({ title: t`Added to purchase lists`, tone: 'ok' })}
        />
      ) : null}
    </>
  );
}

function useStatusLabels(): Record<BomStatus, string> {
  const { t } = useLingui();
  return {
    covered: t`In stock`,
    short: t`Short on stock`,
    review: t`Review match`,
    missing: t`No match`,
  };
}

function Results({
  lines,
  rows,
  names,
  onWish,
}: {
  lines: BomLine[];
  rows: BomResults;
  names: LocationNames;
  onWish?: (draft: WishDraft) => void;
}) {
  const { t } = useLingui();
  const { num } = useFormat();
  const labels = useStatusLabels();
  const counts = { covered: 0, short: 0, review: 0, missing: 0 };
  for (const row of rows) counts[row.status]++;

  return (
    <Section title={<Trans>Inventory results</Trans>}>
      <div role="status" aria-label={t`Match summary`}>
        <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {STATUS_ORDER.map((status) => (
            <div
              key={status}
              className="flex flex-wrap items-baseline gap-x-2 rounded-lg border border-line bg-surface px-3 py-2"
            >
              <dt className="text-small text-ink-2">{labels[status]}</dt>
              <dd className="font-semibold tabular-nums text-ink">{num(counts[status])}</dd>
            </div>
          ))}
        </dl>
      </div>
      <p className="text-small text-ink-2">
        <Trans>
          Use the same units as your inventory. Review suggested matches before counting them as
          stock.
        </Trans>
      </p>
      <ol className="grid min-w-0 gap-3">
        {rows.map((row, index) => {
          const line = lines[index];
          return line ? (
            <ResultRow
              // biome-ignore lint/suspicious/noArrayIndexKey: results stay in pasted row order and may be identical.
              key={index}
              line={line}
              row={row}
              names={names}
              label={labels[row.status]}
              {...(onWish ? { onWish } : {})}
            />
          ) : null;
        })}
      </ol>
    </Section>
  );
}

function ResultRow({
  line,
  row,
  names,
  label,
  onWish,
}: {
  line: BomLine;
  row: BomResults[number];
  names: LocationNames;
  label: string;
  onWish?: (draft: WishDraft) => void;
}) {
  const { num } = useFormat();
  const needed = num(line.quantity);
  const available = num(row.available);
  const shortage = row.shortage ? num(row.shortage) : '';
  const more = num(row.matchCount - row.candidates.length);
  const name = line.description ?? line.partNumber ?? '';
  const toBuy = row.shortage ?? 0;

  return (
    <li className="grid min-w-0 gap-3 rounded-xl border border-line bg-surface p-3.5 sm:px-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 [overflow-wrap:anywhere]">
          <h3 className="font-semibold text-ink">
            <bdi>{line.description ?? line.partNumber}</bdi>
          </h3>
          {line.description && line.partNumber ? (
            <bdi className="font-mono text-small text-ink-2">{line.partNumber}</bdi>
          ) : null}
        </div>
        <Pill tone={TONES[row.status]}>{label}</Pill>
      </div>
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-small text-ink-2">
        <span>
          <Trans>Needed {needed}</Trans>
        </span>
        {row.status === 'covered' || row.status === 'short' ? (
          <span>
            <Trans>Available {available}</Trans>
          </span>
        ) : null}
        {row.status === 'short' ? (
          <span className="font-semibold text-ink">
            <Trans>Short by {shortage}</Trans>
          </span>
        ) : null}
      </div>
      {row.limited ? (
        <p className="text-small text-ink-2">
          <Trans>
            Too many possible matches to check. Try a part number or a more specific description.
          </Trans>
        </p>
      ) : null}
      {row.candidates.length ? (
        <ul className="grid min-w-0 divide-y divide-line border-t border-line">
          {row.candidates.map((candidate) => (
            <CandidateRow key={candidate.id} candidate={candidate} names={names} />
          ))}
        </ul>
      ) : null}
      {row.matchCount > row.candidates.length ? (
        <p className="text-small text-ink-2">
          <Trans>More matching records: {more}</Trans>
        </p>
      ) : null}
      {onWish && toBuy > 0 ? (
        <Button
          variant="secondary"
          size="small"
          className="justify-self-start"
          onPress={() =>
            onWish({
              name,
              quantity: toBuy,
              ...(line.partNumber ? { partNumber: line.partNumber } : {}),
            })
          }
        >
          <Trans>Add to purchase list</Trans>
        </Button>
      ) : null}
    </li>
  );
}

function CandidateRow({
  candidate,
  names,
}: {
  candidate: BomResults[number]['candidates'][number];
  names: LocationNames;
}) {
  const { t } = useLingui();
  const { num, sep } = useFormat();
  const reasons = {
    identifier: t`Exact identifier`,
    name: t`Exact name`,
    alias: t`Alternate name`,
    similar: t`Similar description`,
  };
  const details = [
    names.get(candidate.locationId),
    ...candidate.path,
    candidate.model,
    candidate.barcode,
  ].filter(Boolean);
  const quantity = num(candidate.quantity);

  return (
    <li className="flex min-w-0 flex-wrap items-start justify-between gap-x-4 gap-y-1 py-2.5 last:pb-0">
      <div className="min-w-0 [overflow-wrap:anywhere]">
        <Link
          to="/t/$id"
          params={{ id: addressOf(candidate) }}
          className="font-medium text-ink underline decoration-line underline-offset-2 outline-none hover:decoration-current focus-visible:outline-2 focus-visible:outline-info"
        >
          <bdi>{candidate.name}</bdi>
        </Link>
        {details.length ? (
          <div className="text-small text-ink-2">
            <bdi>{details.join(sep)}</bdi>
          </div>
        ) : null}
      </div>
      <div className="flex flex-wrap gap-x-2 text-small text-ink-2">
        <span>{reasons[candidate.reason]}</span>
        <span>
          <Trans>{quantity} available here</Trans>
        </span>
      </div>
    </li>
  );
}

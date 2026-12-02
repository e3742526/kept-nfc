import {
  type BomLine,
  type BomResults,
  can,
  INSTRUCTION_PDF_MAX_BYTES,
  INSTRUCTION_TEXT_MAX,
  type InstructionPlan,
  type InstructionPlanItem,
} from '@kept/shared';
import { Trans, useLingui } from '@lingui/react/macro';
import { useMutation } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { type FormEvent, useRef, useState } from 'react';
import { api, request } from '@/api/client';
import { inventoryPaths } from '@/api/inventory/paths';
import { useLocations } from '@/api/queries';
import { ErrorState, Notice, Pill, Section } from '@/components/page';
import { type WishDraft, WishSheet } from '@/components/purchase-lists/forms';
import { Button } from '@/components/ui/button';
import { inputClass } from '@/components/ui/field';
import { Select, SelectItem } from '@/components/ui/select';
import { toast } from '@/components/ui/toast';
import { useFormat } from '@/lib/format';
import { useLocationName } from '@/lib/labels';

type Match = BomResults[number];
type Alternative = InstructionPlanItem['alternatives'][number];
const isPdf = (file: File | null) =>
  file !== null && (file.type === 'application/pdf' || /\.pdf$/i.test(file.name));

async function check(locationId: string, lines: BomLine[]) {
  return (await api.post<{ rows: BomResults }>(inventoryPaths.bomCheck, { locationId, lines }))
    .rows;
}

/** Optional and unknown quantities should not consume stock needed by the primary checklist. */
async function checkPlan(locationId: string, requirements: InstructionPlanItem[]) {
  const groups = new Map<string, number[]>();
  for (const [index, item] of requirements.entries()) {
    const key =
      item.category === 'tool' || item.optional || item.quantity === null ? 'separate' : 'required';
    const members = groups.get(key) ?? [];
    members.push(index);
    groups.set(key, members);
  }
  const matches: Array<Match | undefined> = [];
  for (const indexes of groups.values()) {
    const lines = indexes.map((index) => {
      const item = requirements[index] as InstructionPlanItem;
      return {
        description: item.name,
        quantity: item.quantity ?? 1,
        ...(item.partNumber ? { partNumber: item.partNumber } : {}),
      };
    });
    const rows = await check(locationId, lines);
    indexes.forEach((index, offset) => {
      matches[index] = rows[offset];
    });
  }
  return matches;
}

export function InstructionPlanPanel() {
  const { t } = useLingui();
  const { num } = useFormat();
  const locationName = useLocationName();
  const locations = useLocations();
  const eligible = (locations.data ?? []).filter((location) => can(location.role, 'ai.capture'));
  const [selected, setSelected] = useState('');
  const locationId = eligible.find((location) => location.id === selected)?.id ?? eligible[0]?.id;
  const canEdit = eligible.some((loc) => loc.id === locationId && can(loc.role, 'things.edit'));
  const [text, setText] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const upload = useRef<HTMLInputElement>(null);
  const [pages, setPages] = useState('');
  const [wish, setWish] = useState<WishDraft | null>(null);
  const [inputError, setInputError] = useState<string | null>(null);
  const inventory = useMutation({
    networkMode: 'always',
    gcTime: 0,
    mutationFn: ({ id, plan }: { id: string; plan: InstructionPlan }) =>
      checkPlan(id, plan.requirements),
  });
  const analyze = useMutation({
    networkMode: 'always',
    gcTime: 0,
    mutationFn: async (id: string) => {
      if (file && isPdf(file)) {
        const path = inventoryPaths.instructionPlanPdf(id);
        const query = pages.trim() ? `?${new URLSearchParams({ pages: pages.trim() })}` : '';
        const rawBody =
          file.type === 'application/pdf' ? file : new Blob([file], { type: 'application/pdf' });
        return request<InstructionPlan>(path + query, { method: 'POST', rawBody });
      }
      return api.post<InstructionPlan>(inventoryPaths.instructionPlan(id), {
        text: (file ? await file.text() : text).trim(),
      });
    },
    onSuccess: (plan, id) => {
      if (plan.requirements.length) inventory.mutate({ id, plan });
    },
  });
  const busy = analyze.isPending || inventory.isPending;
  const plan = analyze.data;
  const matched = analyze.variables === locationId ? inventory.data : undefined;
  const resultLocation = analyze.variables === locationId ? locationId : undefined;
  const reset = () => {
    setInputError(null);
    analyze.reset();
    inventory.reset();
  };

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!locationId || busy) return;
    reset();
    if (file && isPdf(file) && file.size > INSTRUCTION_PDF_MAX_BYTES) {
      setInputError(t`Choose a PDF up to 25 MB.`);
    } else if (file && !isPdf(file) && !/\.(txt|md)$/i.test(file.name)) {
      setInputError(t`Choose a PDF, text, or Markdown file.`);
    } else if (file && !isPdf(file) && file.size > INSTRUCTION_TEXT_MAX * 4) {
      setInputError(t`Choose a shorter text file or paste an excerpt.`);
    } else {
      analyze.mutate(locationId);
    }
  }

  return (
    <div className="grid gap-4">
      <form onSubmit={submit} className="grid gap-4 rounded-xl border border-line bg-surface p-4">
        <p className="text-small text-ink-2">
          <Trans>
            Upload a plan or paste instructions. The location’s AI provider reads the text and
            SheepKeep checks the requirements against that location’s inventory.
          </Trans>
        </p>
        <Select
          items={eligible}
          label={<Trans>Inventory location</Trans>}
          value={locationId ?? ''}
          isDisabled={busy || !eligible.length}
          onChange={(id) => {
            setSelected(String(id ?? ''));
            reset();
          }}
        >
          {(loc) => {
            const name = locationName(loc);
            return (
              <SelectItem id={loc.id} textValue={name}>
                {name}
              </SelectItem>
            );
          }}
        </Select>
        {locations.data && !eligible.length ? (
          <Notice tone="info">
            <Trans>Choose a location where you can use AI capture.</Trans>
          </Notice>
        ) : null}
        <label className="grid gap-2 text-small font-semibold">
          <Trans>Instruction file</Trans>
          <input
            ref={upload}
            type="file"
            accept=".pdf,.txt,.md,application/pdf,text/plain,text/markdown"
            disabled={busy}
            className={inputClass}
            onChange={(event) => {
              setFile(event.currentTarget.files?.[0] ?? null);
              setPages('');
              reset();
            }}
          />
        </label>
        {file ? (
          <div className="flex flex-wrap items-end gap-3">
            {isPdf(file) ? (
              <label className="grid gap-2 text-small font-semibold">
                <Trans>PDF pages, optional</Trans>
                <input
                  className={inputClass}
                  inputMode="text"
                  placeholder="4-12"
                  maxLength={16}
                  disabled={busy}
                  value={pages}
                  onChange={(event) => {
                    setPages(event.currentTarget.value);
                    reset();
                  }}
                />
              </label>
            ) : null}
            <Button
              variant="secondary"
              size="small"
              isDisabled={busy}
              onPress={() => {
                if (upload.current) upload.current.value = '';
                setFile(null);
                setPages('');
                reset();
              }}
            >
              <Trans>Remove file</Trans>
            </Button>
          </div>
        ) : (
          <label className="grid gap-2 text-small font-semibold">
            <Trans>Paste instructions</Trans>
            <textarea
              className={`${inputClass} resize-y font-normal`}
              rows={6}
              dir="auto"
              maxLength={INSTRUCTION_TEXT_MAX}
              disabled={busy}
              value={text}
              onChange={(event) => {
                setText(event.currentTarget.value);
                reset();
              }}
            />
          </label>
        )}
        {inputError ? <Notice tone="danger">{inputError}</Notice> : null}
        <Button
          type="submit"
          className="justify-self-start"
          isDisabled={!locationId || (!file && !text.trim()) || busy}
        >
          {analyze.isPending ? (
            <Trans>Reading instructions…</Trans>
          ) : (
            <Trans>Check instructions</Trans>
          )}
        </Button>
      </form>
      {analyze.error ? <ErrorState error={analyze.error} /> : null}
      {plan && resultLocation ? (
        <Section title={<Trans>Project requirements</Trans>}>
          <p className="mb-3 text-small text-ink-2">
            <Trans>
              Review the source excerpts and specifications before using inventory matches or
              alternatives. Check diagrams separately for requirements shown only in images.
            </Trans>
          </p>
          {plan.truncated ? (
            <Notice tone="warn">
              <Trans>
                The reading limit was reached. Check a shorter section for additional requirements.
              </Trans>
            </Notice>
          ) : null}
          {plan.omitted > 0 ? (
            <Notice tone="warn">
              <Trans>
                Some suggestions were left out because their source text could not be verified.
              </Trans>
            </Notice>
          ) : null}
          {inventory.isPending ? (
            <p role="status">
              <Trans>Checking inventory…</Trans>
            </p>
          ) : null}
          {inventory.error ? (
            <div className="grid gap-2">
              <ErrorState error={inventory.error} />
              <Button
                variant="secondary"
                onPress={() => inventory.mutate({ id: resultLocation, plan })}
              >
                <Trans>Retry inventory check</Trans>
              </Button>
            </div>
          ) : null}
          {plan.requirements.length === 0 ? (
            <p>
              <Trans>No requirements were found in this text.</Trans>
            </p>
          ) : null}
          {plan.requirements.length ? (
            <ul className="grid gap-3">
              {plan.requirements.map((item, index) => (
                <Requirement
                  key={JSON.stringify([item.category, item.name, item.evidence])}
                  item={item}
                  locationId={resultLocation}
                  match={matched?.[index]}
                  onWish={canEdit ? setWish : undefined}
                  pageLabel={item.page === null ? null : t`PDF page ${num(item.page)}`}
                />
              ))}
            </ul>
          ) : null}
        </Section>
      ) : null}
      {wish && resultLocation ? (
        <WishSheet
          draft={wish}
          locationId={resultLocation}
          onClose={() => setWish(null)}
          onSaved={() => toast({ title: t`Added to purchase lists`, tone: 'ok' })}
        />
      ) : null}
    </div>
  );
}

function Requirement({
  item,
  locationId,
  match,
  onWish,
  pageLabel,
}: {
  item: InstructionPlanItem;
  locationId: string;
  match: Match | undefined;
  onWish: ((draft: WishDraft) => void) | undefined;
  pageLabel: string | null;
}) {
  const { t } = useLingui();
  const { num, sep } = useFormat();
  const categories = {
    tool: t`Tool`,
    material: t`Material`,
    consumable: t`Consumable`,
    safety: t`Safety equipment`,
  };
  const shortage = item.quantity === null || !match ? null : match.shortage;
  return (
    <li className="grid gap-2 rounded-xl border border-line bg-surface p-3.5">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="font-semibold">
          <bdi>{item.name}</bdi>
        </h3>
        <Pill>{categories[item.category]}</Pill>
        {item.optional ? (
          <Pill>
            <Trans>Optional</Trans>
          </Pill>
        ) : null}
        {item.critical ? (
          <Pill tone="warn">
            <Trans>Verify specifications</Trans>
          </Pill>
        ) : null}
      </div>
      <p className="text-small">
        {item.quantity !== null ? (
          <Trans>Required quantity {num(item.quantity)}</Trans>
        ) : (
          <Trans>Confirm amount</Trans>
        )}
        {item.measure ? (
          <>
            {sep}
            <bdi>{item.measure}</bdi>
          </>
        ) : null}
        {item.partNumber && !item.name.includes(item.partNumber) ? (
          <>
            {sep}
            <bdi>{item.partNumber}</bdi>
          </>
        ) : null}
      </p>
      <p className="text-small text-ink-2">
        {pageLabel ? (
          <>
            {pageLabel}
            {sep}
          </>
        ) : null}
        <q>
          <bdi>{item.evidence}</bdi>
        </q>
      </p>
      {match ? <InventoryMatch match={match} countKnown={item.quantity !== null} /> : null}
      {match && (match.status !== 'covered' || item.quantity === null) && onWish ? (
        <Button
          className="justify-self-start"
          size="small"
          variant="secondary"
          onPress={() =>
            onWish({
              name: item.name,
              quantity: shortage,
              ...(item.partNumber ? { partNumber: item.partNumber } : {}),
            })
          }
        >
          <Trans>Add to purchase list</Trans>
        </Button>
      ) : null}
      {item.alternatives.length ? (
        <div className="grid gap-2 border-t border-line pt-2">
          <h4 className="text-small font-semibold">
            <Trans>Alternatives to verify</Trans>
          </h4>
          <ul className="grid gap-3">
            {item.alternatives.map((alternative) => (
              <AlternativeMatch
                key={alternative.name}
                alternative={alternative}
                locationId={locationId}
              />
            ))}
          </ul>
        </div>
      ) : null}
    </li>
  );
}

function AlternativeMatch({
  alternative,
  locationId,
}: {
  alternative: Alternative;
  locationId: string;
}) {
  const { num, sep } = useFormat();
  const checkAlternative = useMutation({
    networkMode: 'always',
    gcTime: 0,
    mutationFn: async () =>
      (
        await check(locationId, [
          {
            description: alternative.name,
            quantity: alternative.quantity ?? 1,
          },
        ])
      )[0],
  });
  return (
    <li className="grid gap-1 text-small">
      <p>
        <strong>
          <bdi>{alternative.name}</bdi>
        </strong>
        {sep}
        {alternative.evidence ? <Trans>From the instructions</Trans> : <Trans>AI suggestion</Trans>}
      </p>
      <p>
        <bdi>{alternative.reason}</bdi>
      </p>
      {alternative.quantity === null ? null : (
        <p>
          <Trans>Required quantity {num(alternative.quantity)}</Trans>
        </p>
      )}
      {alternative.evidence ? (
        <p className="text-ink-2">
          {alternative.page !== null ? (
            <>
              <Trans>PDF page {num(alternative.page)}</Trans>
              {sep}
            </>
          ) : null}
          <q>
            <bdi>{alternative.evidence}</bdi>
          </q>
        </p>
      ) : null}
      {checkAlternative.error ? <ErrorState error={checkAlternative.error} /> : null}
      {checkAlternative.data ? (
        <InventoryMatch match={checkAlternative.data} countKnown={alternative.quantity !== null} />
      ) : (
        <Button
          variant="secondary"
          size="small"
          className="justify-self-start"
          isPending={checkAlternative.isPending}
          onPress={() => checkAlternative.mutate()}
        >
          <Trans>Check alternative in inventory</Trans>
        </Button>
      )}
    </li>
  );
}

function InventoryMatch({ match, countKnown }: { match: Match; countKnown: boolean }) {
  const { t } = useLingui();
  const { num, sep } = useFormat();
  const shortage = num(match.shortage ?? 0);
  const labels = {
    covered: countKnown ? t`In stock` : t`Found in inventory`,
    short: countKnown
      ? t`Short by ${shortage}`
      : match.available > 0
        ? t`Found in inventory`
        : t`No available stock found`,
    review: t`Review match`,
    missing: t`No match`,
  };
  return (
    <div className="grid gap-1 text-small">
      <p className="font-semibold">{labels[match.status]}</p>
      {match.candidates.length ? (
        <ul className="grid gap-1">
          {match.candidates.map((candidate) => (
            <li key={candidate.id}>
              <Link
                to="/t/$id"
                params={{ id: candidate.shortCode ?? candidate.id }}
                className="text-ink underline"
              >
                <bdi>{candidate.name}</bdi>
              </Link>
              {candidate.path.length ? (
                <>
                  {sep}
                  <bdi>{candidate.path.join(' / ')}</bdi>
                </>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

import { today } from '@internationalized/date';
import {
  can,
  normalize,
  type PurchaseLists,
  type PurchaseProject,
  type PurchaseWish,
  PurchaseWishBody,
  type PurchaseWishChange,
} from '@kept/shared';
import { Trans, useLingui } from '@lingui/react/macro';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { isApiError } from '@/api/client';
import { useThing, useThings } from '@/api/inventory/queries';
import { useInvalidateThing } from '@/api/inventory/thing-api';
import { useLocations } from '@/api/queries';
import { ErrorState, LoadingRows, Notice, useErrorText } from '@/components/page';
import { Sheet } from '@/components/places/sheet';
import { Button } from '@/components/ui/button';
import { Combobox } from '@/components/ui/combobox';
import { DatePicker } from '@/components/ui/date-picker';
import { DialogFooter } from '@/components/ui/dialog';
import { Select, SelectItem } from '@/components/ui/select';
import { TextField } from '@/components/ui/text-field';
import { TickBox } from '@/components/ui/tick-box';
import { useLocationName } from '@/lib/labels';
import { purchaseListsApi, purchaseListsKey, usePurchaseLists } from './api';

export function ProjectForm({
  locationId,
  onCreated,
}: {
  locationId: string;
  onCreated: (project: PurchaseProject) => void;
}) {
  const { t } = useLingui();
  const errorText = useErrorText();
  const client = useQueryClient();
  const [name, setName] = useState('');
  const create = useMutation({
    networkMode: 'always',
    mutationFn: () => purchaseListsApi.createProject(locationId, name.trim()),
    onSuccess: async (project) => {
      await client.invalidateQueries({ queryKey: purchaseListsKey(locationId) });
      onCreated(project);
    },
  });
  const duplicate = isApiError(create.error) && create.error.code === 'conflict';

  return (
    <form
      className="grid gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (name.trim() && !create.isPending) create.mutate();
      }}
    >
      <TextField
        label={t`Project name`}
        value={name}
        onChange={setName}
        inputProps={{ maxLength: 120 }}
        autoFocus
        isRequired
      />
      {create.error ? (
        <Notice tone="danger">
          {duplicate ? t`A project with this name already exists.` : errorText(create.error)}
        </Notice>
      ) : null}
      <DialogFooter>
        <Button type="submit" isPending={create.isPending} isDisabled={!name.trim()}>
          <Trans>Create project</Trans>
        </Button>
      </DialogFooter>
    </form>
  );
}

export type WishDraft = { name: string; partNumber?: string; quantity: number | null };

export function WishSheet({
  locationId,
  projectId,
  draft,
  wish,
  onClose,
  onSaved,
}: {
  locationId?: string;
  projectId?: string;
  draft?: WishDraft;
  wish?: PurchaseWish;
  onClose: () => void;
  onSaved?: () => void;
}) {
  const { t } = useLingui();
  const locations = useLocations();
  const locationName = useLocationName();
  const [selected, setSelected] = useState('');
  const writable = (locations.data ?? []).filter((l) => can(l.role, 'things.edit'));
  const id = locationId ?? (selected || writable[0]?.id || '');
  const lists = usePurchaseLists(id);
  return (
    <Sheet
      isOpen
      onOpenChange={(open) => !open && onClose()}
      title={wish ? t`Edit wishlist item` : t`Add wishlist item`}
    >
      {!locationId && writable.length ? (
        <Select
          label={t`Purchase list location`}
          items={writable}
          value={id}
          onChange={(key) => setSelected(String(key ?? ''))}
        >
          {(loc) => (
            <SelectItem id={loc.id} textValue={locationName(loc)}>
              {locationName(loc)}
            </SelectItem>
          )}
        </Select>
      ) : null}
      {locations.isPending || (id && lists.isPending) ? (
        <LoadingRows rows={2} />
      ) : locations.isError ? (
        <ErrorState error={locations.error} onRetry={() => locations.refetch()} />
      ) : lists.isError ? (
        <ErrorState error={lists.error} onRetry={() => lists.refetch()} />
      ) : lists.data?.canEdit ? (
        <WishForm
          key={id}
          locationId={id}
          lists={lists.data}
          {...(projectId ? { projectId } : {})}
          {...(draft ? { draft } : {})}
          {...(wish ? { wish } : {})}
          onSaved={() => {
            onSaved?.();
            onClose();
          }}
        />
      ) : (
        <Notice>
          <Trans>You need edit access to a location to add wishlist items.</Trans>
        </Notice>
      )}
    </Sheet>
  );
}

function WishForm({
  locationId,
  lists,
  projectId,
  draft,
  wish,
  onSaved,
}: {
  locationId: string;
  lists: PurchaseLists;
  projectId?: string;
  draft?: WishDraft;
  wish?: PurchaseWish;
  onSaved: () => void;
}) {
  const { t } = useLingui();
  const errorText = useErrorText();
  const client = useQueryClient();
  const [name, setName] = useState(wish?.name ?? draft?.name ?? '');
  const [partNumber, setPartNumber] = useState(wish?.partNumber ?? draft?.partNumber ?? '');
  const [quantity, setQuantity] = useState(
    wish ? String(wish.quantity) : draft?.quantity === null ? '' : String(draft?.quantity ?? 1),
  );
  const [projects, setProjects] = useState(wish?.projectIds ?? (projectId ? [projectId] : []));
  const amount = normalize(quantity).replace('٫', '.');
  const fields = PurchaseWishBody.safeParse({
    name,
    partNumber: partNumber.trim() || null,
    quantity: /^\d+(\.\d{1,3})?$/.test(amount) ? Number(amount) : NaN,
    projectIds: projects,
  });
  const invalidQuantity =
    Boolean(quantity) &&
    !fields.success &&
    fields.error.issues.some((issue) => issue.path[0] === 'quantity');
  const save = useMutation({
    networkMode: 'always',
    mutationFn: (values: NonNullable<typeof fields.data>) =>
      wish
        ? purchaseListsApi.updateWish(locationId, wish, { action: 'edit', ...values })
        : purchaseListsApi.createWish(locationId, values),
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: purchaseListsKey(locationId) });
      onSaved();
    },
  });
  if (!lists.projects.length) {
    return (
      <>
        <p className="text-small text-ink-2">
          <Trans>Create a project for this purchase list.</Trans>
        </p>
        <ProjectForm locationId={locationId} onCreated={(added) => setProjects([added.id])} />
      </>
    );
  }
  return (
    <form
      className="grid gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (fields.success && !save.isPending) save.mutate(fields.data);
      }}
    >
      <TextField
        label={t`Item name`}
        {...(name.trim().length > 200
          ? { isInvalid: true, errorMessage: t`Use up to 200 characters for the item name.` }
          : {})}
        value={name}
        onChange={setName}
        inputProps={{ maxLength: 200 }}
        isRequired
      />
      <div className="grid gap-3 sm:grid-cols-2">
        <TextField
          label={t`Part number`}
          {...(partNumber.trim().length > 120
            ? { isInvalid: true, errorMessage: t`Use up to 120 characters for the part number.` }
            : {})}
          value={partNumber}
          onChange={setPartNumber}
          inputProps={{ maxLength: 120 }}
        />
        <TextField
          label={t`Quantity`}
          {...(invalidQuantity
            ? {
                isInvalid: true,
                errorMessage: t`Enter a positive quantity with up to three decimal places.`,
              }
            : {})}
          value={quantity}
          onChange={setQuantity}
          inputProps={{ inputMode: 'decimal' }}
          isRequired
        />
      </div>
      <fieldset className="grid min-w-0 rounded-lg border border-line px-3 pb-1">
        <legend className="px-1 text-small font-semibold">
          <Trans>Projects</Trans>
        </legend>
        <p className="text-small text-ink-2">
          <Trans>Select every project that can share this purchase.</Trans>
        </p>
        {lists.projects.map((project) => (
          <TickBox
            key={project.id}
            isSelected={projects.includes(project.id)}
            isDisabled={save.isPending}
            onChange={(on) =>
              setProjects((previous) =>
                on ? [...previous, project.id] : previous.filter((id) => id !== project.id),
              )
            }
          >
            <bdi>{project.name}</bdi>
          </TickBox>
        ))}
      </fieldset>
      {save.error ? <Notice tone="danger">{errorText(save.error)}</Notice> : null}
      <DialogFooter>
        <Button type="submit" isDisabled={!fields.success} isPending={save.isPending}>
          <Trans>Save wishlist item</Trans>
        </Button>
      </DialogFooter>
    </form>
  );
}

export function useUpdatePurchaseWish(
  locationId: string,
  wish: PurchaseWish,
  onSuccess: () => void,
) {
  const client = useQueryClient();
  const invalidateThing = useInvalidateThing();
  return useMutation({
    networkMode: 'always',
    mutationFn: (change: PurchaseWishChange) =>
      purchaseListsApi.updateWish(locationId, wish, change),
    onSuccess: async (item, change) => {
      await client.invalidateQueries({ queryKey: purchaseListsKey(locationId) });
      if (change.action === 'record' && item.thing) await invalidateThing(item.thing.id);
      onSuccess();
    },
    onError: (error) => {
      if (isApiError(error) && error.status === 412)
        void client.invalidateQueries({ queryKey: purchaseListsKey(locationId) });
    },
  });
}

export function PurchaseSheet({
  locationId,
  timezone,
  wish,
  onClose,
}: {
  locationId: string;
  timezone: string;
  wish: PurchaseWish;
  onClose: () => void;
}) {
  const { t } = useLingui();
  const errorText = useErrorText();
  const localToday = today(timezone).toString();
  const [date, setDate] = useState<string | null>(localToday);
  const [link, setLink] = useState(false);
  const [search, setSearch] = useState('');
  const [thingId, setThingId] = useState<string | null>(null);
  const found = useThings({ locationId, q: search.trim(), limit: 30 }, link);
  const thing = useThing(thingId ?? '');
  const options = (found.data?.pages.flatMap(({ items }) => items) ?? [])
    .filter((item) => item.name)
    .map((item) => ({ id: item.id, label: item.name ?? '', description: item.shortCode ?? '' }));
  const update = useUpdatePurchaseWish(locationId, wish, onClose);
  const existing = Boolean(thingId && thing.data?.purchase?.purchasedOn);

  return (
    <Sheet isOpen onOpenChange={(open) => !open && onClose()} title={t`Mark purchased`}>
      <p className="text-small text-ink-2">
        <Trans>This checks off the item in every project that shares it.</Trans>
      </p>
      <TickBox isSelected={link} isDisabled={update.isPending} onChange={setLink}>
        <Trans>Link an existing purchase</Trans>
      </TickBox>
      {link ? (
        <>
          <Combobox
            label={t`Inventory item`}
            items={options}
            selectedKey={thingId}
            onInputChange={setSearch}
            onSelectionChange={(key) => setThingId(key === null ? null : String(key))}
            emptyText={t`No inventory matches`}
          />
          {thingId && thing.isSuccess && !existing ? (
            <Notice>
              <Trans>Choose an inventory item with a recorded purchase.</Trans>
            </Notice>
          ) : null}
          {found.error || (thingId && thing.error) ? (
            <ErrorState error={found.error ?? thing.error} />
          ) : null}
        </>
      ) : (
        <DatePicker
          label={t`Purchased on`}
          value={date}
          onChange={setDate}
          maxValue={localToday}
          description={t`SheepKeep adds this item to inventory in the Unplaced area.`}
        />
      )}
      {update.error ? <Notice tone="danger">{errorText(update.error)}</Notice> : null}
      <DialogFooter>
        <Button variant="secondary" onPress={onClose} isDisabled={update.isPending}>
          <Trans>Cancel</Trans>
        </Button>
        <Button
          isPending={update.isPending}
          isDisabled={link ? !existing : !date || date > localToday}
          onPress={() => {
            if (link && thingId && existing) update.mutate({ action: 'link', thingId });
            else if (!link && date) update.mutate({ action: 'record', purchasedOn: date });
          }}
        >
          {link ? <Trans>Link purchase</Trans> : <Trans>Record purchase</Trans>}
        </Button>
      </DialogFooter>
    </Sheet>
  );
}

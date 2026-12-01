import type { PurchaseProject, PurchaseWish } from '@kept/shared';
import { Trans, useLingui } from '@lingui/react/macro';
import { getRouteApi, Link } from '@tanstack/react-router';
import { useState } from 'react';
import { useAllLocations } from '@/api/queries';
import {
  ErrorState,
  LinkButton,
  LoadingRows,
  Notice,
  Page,
  Pill,
  Section,
} from '@/components/page';
import { Sheet } from '@/components/places/sheet';
import { Button } from '@/components/ui/button';
import { Select, SelectItem } from '@/components/ui/select';
import { useFormat } from '@/lib/format';
import { useLocationName } from '@/lib/labels';
import { usePurchaseLists } from './api';
import { ProjectForm, PurchaseSheet, useUpdatePurchaseWish, WishSheet } from './forms';

const route = getRouteApi('/_app/purchase-lists');
type Overlay = { kind: 'project' | 'wish' } | { kind: 'edit' | 'purchase'; wish: PurchaseWish };

export function PurchaseListsScreen() {
  const { t } = useLingui();
  const { locationId, projectId } = route.useSearch();
  const navigate = route.useNavigate();
  const locations = useAllLocations();
  const locationName = useLocationName();
  const locationOptions =
    locations.data?.filter((location) => !location.hidden || location.id === locationId) ?? [];
  const loc = locationOptions.find((location) => location.id === locationId) ?? locationOptions[0];
  const lists = usePurchaseLists(loc?.id ?? '');
  const projects = lists.data?.projects ?? [];
  const active = projects.find((project) => project.id === projectId) ?? projects[0];
  const wishes = (lists.data?.wishes ?? []).filter(
    (wish) => active && wish.projectIds.includes(active.id),
  );
  const [overlay, setOverlay] = useState<Overlay | null>(null);
  const close = () => setOverlay(null);

  return (
    <Page
      title={t`Purchase lists`}
      back="/more"
      wide
      actions={
        <LinkButton to="/bom" size="small">
          <Trans>Check a BOM</Trans>
        </LinkButton>
      }
    >
      {locations.isPending ? (
        <LoadingRows rows={2} />
      ) : locations.isError ? (
        <ErrorState error={locations.error} onRetry={() => locations.refetch()} />
      ) : !loc ? (
        <Notice>
          <Trans>Add an inventory location to start a purchase list.</Trans>
        </Notice>
      ) : (
        <>
          <div className="grid items-end gap-3 rounded-xl border border-line bg-surface p-4 sm:grid-cols-[1fr_1fr_auto]">
            <Select
              label={t`Location`}
              items={locationOptions}
              value={loc.id}
              onChange={(key) => {
                if (key) void navigate({ search: { locationId: String(key) } });
              }}
            >
              {(location) => (
                <SelectItem id={location.id} textValue={locationName(location)}>
                  {locationName(location)}
                </SelectItem>
              )}
            </Select>
            {active ? (
              <Select
                label={t`Project`}
                items={projects}
                value={active.id}
                onChange={(key) => {
                  if (key)
                    void navigate({ search: { locationId: loc.id, projectId: String(key) } });
                }}
              >
                {(project) => (
                  <SelectItem id={project.id} textValue={project.name}>
                    {project.name}
                  </SelectItem>
                )}
              </Select>
            ) : null}
            {lists.data?.canEdit ? (
              <Button
                variant="secondary"
                className="justify-self-start sm:col-start-3"
                onPress={() => setOverlay({ kind: 'project' })}
              >
                <Trans>New project</Trans>
              </Button>
            ) : null}
          </div>
          {lists.isPending ? (
            <LoadingRows rows={2} />
          ) : lists.isError ? (
            <ErrorState error={lists.error} onRetry={() => lists.refetch()} />
          ) : active ? (
            <>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h2 className="min-w-0 font-semibold text-title [overflow-wrap:anywhere]">
                  <bdi>{active.name}</bdi>
                </h2>
                {lists.data?.canEdit ? (
                  <Button onPress={() => setOverlay({ kind: 'wish' })}>
                    <Trans>Add wishlist item</Trans>
                  </Button>
                ) : null}
              </div>
              <WishGroup
                title={t`To buy`}
                empty={t`Nothing left to buy for this project.`}
                wishes={wishes.filter((wish) => !wish.purchasedOn)}
                projects={projects}
                locationId={loc.id}
                canEdit={lists.data?.canEdit ?? false}
                onOpen={setOverlay}
              />
              <WishGroup
                title={t`Purchased`}
                empty={t`No purchases recorded for this project yet.`}
                wishes={wishes.filter((wish) => wish.purchasedOn)}
                projects={projects}
                locationId={loc.id}
                canEdit={lists.data?.canEdit ?? false}
                onOpen={setOverlay}
              />
            </>
          ) : (
            <Notice>
              <Trans>Start a project to make its purchase list.</Trans>
            </Notice>
          )}
          {overlay?.kind === 'project' ? (
            <Sheet isOpen onOpenChange={(open) => !open && close()} title={t`New project`}>
              <ProjectForm
                locationId={loc.id}
                onCreated={(project) => {
                  void navigate({ search: { locationId: loc.id, projectId: project.id } });
                  close();
                }}
              />
            </Sheet>
          ) : null}
          {overlay?.kind === 'wish' && active ? (
            <WishSheet locationId={loc.id} projectId={active.id} onClose={close} />
          ) : null}
          {overlay?.kind === 'edit' ? (
            <WishSheet locationId={loc.id} wish={overlay.wish} onClose={close} />
          ) : null}
          {overlay?.kind === 'purchase' ? (
            <PurchaseSheet
              locationId={loc.id}
              timezone={loc.timezone}
              wish={overlay.wish}
              onClose={close}
            />
          ) : null}
        </>
      )}
    </Page>
  );
}

function WishGroup({
  title,
  empty,
  wishes,
  projects,
  locationId,
  canEdit,
  onOpen,
}: {
  title: string;
  empty: string;
  wishes: PurchaseWish[];
  projects: PurchaseProject[];
  locationId: string;
  canEdit: boolean;
  onOpen: (overlay: Overlay) => void;
}) {
  return (
    <Section title={title}>
      {wishes.length ? (
        <ul className="grid gap-2">
          {wishes.map((wish) => (
            <WishRow
              key={wish.id}
              wish={wish}
              projects={projects}
              locationId={locationId}
              canEdit={canEdit}
              onOpen={onOpen}
            />
          ))}
        </ul>
      ) : (
        <p className="text-small text-ink-2">{empty}</p>
      )}
    </Section>
  );
}

function WishRow({
  wish,
  projects,
  locationId,
  canEdit,
  onOpen,
}: {
  wish: PurchaseWish;
  projects: PurchaseProject[];
  locationId: string;
  canEdit: boolean;
  onOpen: (overlay: Overlay) => void;
}) {
  const { t } = useLingui();
  const { num, date } = useFormat();
  const reopen = useUpdatePurchaseWish(locationId, wish, () => undefined);
  const qty = num(wish.quantity);
  const when = wish.purchasedOn ? date(wish.purchasedOn) : null;
  return (
    <li className="grid gap-2 rounded-xl border border-line bg-surface p-3.5 sm:p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 [overflow-wrap:anywhere]">
          <h3 className="font-semibold text-ink">
            <bdi>{wish.name}</bdi>
          </h3>
          <div className="flex flex-wrap gap-x-3 text-small text-ink-2">
            <span>
              <Trans>Quantity {qty}</Trans>
            </span>
            {wish.partNumber ? <bdi className="font-mono">{wish.partNumber}</bdi> : null}
            {when ? (
              <span>
                <Trans>Purchased {when}</Trans>
              </span>
            ) : null}
          </div>
        </div>
        {wish.thing ? (
          <Link
            className="text-small font-semibold text-ink underline underline-offset-2"
            to="/t/$id"
            params={{ id: wish.thing.id }}
          >
            <Trans>View inventory item</Trans>
          </Link>
        ) : null}
      </div>
      {wish.projectIds.length > 1 ? (
        <ul className="flex flex-wrap gap-1.5" aria-label={t`Projects sharing this item`}>
          {projects
            .filter((project) => wish.projectIds.includes(project.id))
            .map((project) => (
              <li key={project.id}>
                <Pill>
                  <bdi className="[overflow-wrap:anywhere]">{project.name}</bdi>
                </Pill>
              </li>
            ))}
        </ul>
      ) : null}
      {canEdit ? (
        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" size="small" onPress={() => onOpen({ kind: 'edit', wish })}>
            <Trans>Edit wishlist item</Trans>
          </Button>
          {wish.purchasedOn ? (
            <Button
              variant="ghost"
              size="small"
              isPending={reopen.isPending}
              onPress={() => reopen.mutate({ action: 'reopen' })}
            >
              <Trans>Move back to To buy</Trans>
            </Button>
          ) : (
            <Button size="small" onPress={() => onOpen({ kind: 'purchase', wish })}>
              <Trans>Mark purchased</Trans>
            </Button>
          )}
        </div>
      ) : null}
      {reopen.error ? <ErrorState error={reopen.error} /> : null}
    </li>
  );
}

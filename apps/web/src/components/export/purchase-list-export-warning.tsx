import { Trans } from '@lingui/react/macro';

export function PurchaseListExportWarning() {
  return (
    <p className="m-0 text-small text-ink-2">
      <Trans>
        Project purchase lists stay on this server. The ZIP leaves out open and completed wishes and
        their links across projects.
      </Trans>
    </p>
  );
}

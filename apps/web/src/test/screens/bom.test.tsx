import { fireEvent, screen, within } from '@testing-library/react';
import { expect, it } from 'vitest';
import { inventoryPaths } from '@/api/inventory/paths';
import { renderApp } from '@/test/app';

it('checks a pasted BOM from Search and links to exact and possible inventory matches', async () => {
  const { user, mock } = await renderApp('/search');
  await user.click(
    await within(await screen.findByRole('main')).findByRole('link', { name: 'Check a BOM' }),
  );
  const input = await screen.findByRole('textbox', { name: 'Bill of materials' });
  fireEvent.change(input, {
    target: {
      value:
        'Part Number\tDescription\tQty\n7KQ4MZ\tMonitor cable\t4\n\tdisplay cable\t1\nZ-801\tUnknown relay\t1',
    },
  });
  await user.click(screen.getByRole('button', { name: 'Check inventory' }));

  const exact = within(
    (await screen.findByRole('heading', { name: 'Monitor cable' })).closest('li') as HTMLElement,
  );
  expect(exact.getByText('Short on stock')).toBeInTheDocument();
  expect(exact.getByText('Short by 1')).toBeInTheDocument();
  expect(exact.getByRole('link', { name: 'HDMI cable, 2 m' })).toHaveAttribute('href', '/t/7KQ4MZ');

  const likely = within(
    screen.getByRole('heading', { name: 'display cable' }).closest('li') as HTMLElement,
  );
  expect(likely.getByText('Review match')).toBeInTheDocument();
  expect(likely.getByText('Alternate name')).toBeInTheDocument();

  const missing = within(
    screen.getByRole('heading', { name: 'Unknown relay' }).closest('li') as HTMLElement,
  );
  expect(missing.getByText('No match')).toBeInTheDocument();
  expect(mock.lastCall('POST', inventoryPaths.bomCheck)?.body).toMatchObject({
    lines: [
      { partNumber: '7KQ4MZ', quantity: 4 },
      { description: 'display cable', quantity: 1 },
      { partNumber: 'Z-801', quantity: 1 },
    ],
  });

  fireEvent.change(input, { target: { value: 'Description,Qty\nCable,0' } });
  expect(screen.queryByRole('heading', { name: 'Monitor cable' })).not.toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Check inventory' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(/quantity.*row 2/i);
});

it('reviews extracted requirements, checks an alternative separately, and drafts a project purchase', async () => {
  const { user, mock } = await renderApp('/bom', {
    setup: (api) => {
      api.on('POST', inventoryPaths.instructionPlan(':locationId'), () => ({
        requirements: [
          {
            name: 'Workshop terminal',
            partNumber: 'T-X99',
            category: 'material',
            quantity: 2,
            measure: null,
            optional: false,
            critical: false,
            evidence: 'The assembly uses two workshop terminals.',
            alternatives: [
              {
                name: 'HDMI cable, 2 m',
                quantity: 1,
                reason: 'Use the documented adapter.',
                evidence: 'The alternate connection uses an HDMI cable.',
                page: null,
              },
            ],
            page: null,
          },
        ],
        omitted: 0,
        truncated: false,
      }));
    },
  });
  await user.click(await screen.findByRole('tab', { name: 'Project instructions' }));
  fireEvent.change(screen.getByRole('textbox', { name: 'Paste instructions' }), {
    target: { value: 'The assembly uses two workshop terminals.' },
  });
  await user.click(screen.getByRole('button', { name: 'Check instructions' }));
  const row = within(
    (await screen.findByRole('heading', { name: 'Workshop terminal' })).closest(
      'li',
    ) as HTMLElement,
  );
  expect(await row.findByText('No match')).toBeInTheDocument();
  expect(row.getByText(/From the instructions/)).toBeInTheDocument();
  await user.click(row.getByRole('button', { name: 'Check alternative in inventory' }));
  expect(mock.lastCall('POST', inventoryPaths.bomCheck)?.body).toMatchObject({
    lines: [{ description: 'HDMI cable, 2 m', quantity: 1 }],
  });
  expect(row.getAllByText('No match').length).toBeGreaterThan(0);
  expect(mock.calls.some(({ path }) => path.endsWith('/purchase-wishes'))).toBe(false);
  await user.click(row.getByRole('button', { name: 'Add to purchase list' }));
  expect(await screen.findByRole('dialog')).toHaveTextContent('Create a project');
});

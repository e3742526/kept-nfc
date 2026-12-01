import { fireEvent, screen, within } from '@testing-library/react';
import { expect, it } from 'vitest';
import { renderApp } from '@/test/app';

async function addProject(user: Awaited<ReturnType<typeof renderApp>>['user'], name: string) {
  await user.click(await screen.findByRole('button', { name: 'New project' }));
  const dialog = await screen.findByRole('dialog', { name: 'New project' });
  await user.type(within(dialog).getByRole('textbox', { name: 'Project name' }), name);
  await user.click(within(dialog).getByRole('button', { name: 'Create project' }));
  await screen.findByRole('heading', { name });
}

it('shares one wish between projects and records a purchase on both lists', async () => {
  const { user } = await renderApp('/purchase-lists');
  await addProject(user, 'Workbench');
  await addProject(user, 'Optics lab');

  await user.click(screen.getByRole('button', { name: 'Add wishlist item' }));
  const editor = await screen.findByRole('dialog', { name: 'Add wishlist item' });
  await user.type(
    within(editor).getByRole('textbox', { name: 'Item name' }),
    'Electron microscope',
  );
  await user.click(within(editor).getByRole('checkbox', { name: 'Workbench' }));
  await user.click(within(editor).getByRole('button', { name: 'Save wishlist item' }));
  await screen.findByText('Electron microscope');
  await user.click(screen.getByRole('button', { name: 'Mark purchased' }));
  const purchase = await screen.findByRole('dialog', { name: 'Mark purchased' });
  await user.click(within(purchase).getByRole('button', { name: 'Record purchase' }));
  const first = await screen.findByRole('link', { name: 'View inventory item' });
  const thingHref = first.getAttribute('href');

  await user.click(screen.getByRole('button', { name: /Optics lab.*Project|Project.*Optics lab/ }));
  await user.click(await screen.findByRole('option', { name: 'Workbench' }));
  await screen.findByRole('heading', { name: 'Workbench' });
  const second = await screen.findByRole('link', { name: 'View inventory item' });
  expect(second).toHaveAttribute('href', thingHref);
  expect(screen.queryByRole('button', { name: 'Mark purchased' })).not.toBeInTheDocument();
});

it('prefills the missing quantity when adding a BOM shortage to a project', async () => {
  const { user } = await renderApp('/bom');
  fireEvent.change(await screen.findByRole('textbox', { name: 'Bill of materials' }), {
    target: { value: 'Part Number\tDescription\tQty\n7KQ4MZ\tMonitor cable\t4' },
  });
  await user.click(screen.getByRole('button', { name: 'Check inventory' }));
  await user.click(await screen.findByRole('button', { name: 'Add to purchase list' }));
  const dialog = await screen.findByRole('dialog', { name: 'Add wishlist item' });
  await user.type(
    await within(dialog).findByRole('textbox', { name: 'Project name' }),
    'Monitor rig',
  );
  await user.click(within(dialog).getByRole('button', { name: 'Create project' }));
  expect(await within(dialog).findByRole('textbox', { name: 'Item name' })).toHaveValue(
    'Monitor cable',
  );
  expect(within(dialog).getByRole('textbox', { name: 'Quantity' })).toHaveValue('1');
  expect(within(dialog).getByRole('textbox', { name: 'Part number' })).toHaveValue('7KQ4MZ');
  await user.click(within(dialog).getByRole('button', { name: 'Save wishlist item' }));
  expect(await screen.findByText('Added to purchase lists')).toBeInTheDocument();
  expect(screen.getByRole('heading', { name: 'Monitor cable' })).toBeInTheDocument();
});

it('links a purchase already recorded for an inventory item', async () => {
  const { user } = await renderApp('/purchase-lists');
  await user.click(
    await screen.findByRole('button', { name: /Personal.*Location|Location.*Personal/ }),
  );
  await user.click(await screen.findByRole('option', { name: 'Home' }));
  await addProject(user, 'Media room');
  await user.click(screen.getByRole('button', { name: 'Add wishlist item' }));
  const editor = await screen.findByRole('dialog', { name: 'Add wishlist item' });
  await user.type(within(editor).getByRole('textbox', { name: 'Item name' }), 'Television');
  await user.click(within(editor).getByRole('button', { name: 'Save wishlist item' }));
  await user.click(await screen.findByRole('button', { name: 'Mark purchased' }));
  const dialog = await screen.findByRole('dialog', { name: 'Mark purchased' });
  await user.click(within(dialog).getByRole('checkbox', { name: 'Link an existing purchase' }));
  await user.type(within(dialog).getByRole('combobox', { name: 'Inventory item' }), 'Samsung TV');
  await user.click(await screen.findByRole('option', { name: /Samsung TV/ }));
  await user.click(within(dialog).getByRole('button', { name: 'Link purchase' }));
  expect(await screen.findByRole('link', { name: 'View inventory item' })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Mark purchased' })).not.toBeInTheDocument();
});

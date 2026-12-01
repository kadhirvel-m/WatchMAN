import { expect, test } from '@playwright/test';
import { login, resetMock, USERS } from './helpers';

const CAM = '00000000-0000-4000-8005-000000000002';

test.beforeEach(async ({ page }) => {
  await resetMock(page);
  await login(page, USERS.owner);
});

test('draw a zone on the snapshot, name it, save and restore an old version (P13)', async ({ page }) => {
  await page.goto(`/cameras/${CAM}/zones`);
  const list = page.getByTestId('zone-list');
  await expect(list.getByRole('listitem')).toHaveCount(2);

  await page.getByTestId('draw-mode').click();
  const canvas = page.getByTestId('zone-canvas');
  const box = (await canvas.boundingBox())!;
  const at = (fx: number, fy: number) => ({ x: box.x + box.width * fx, y: box.y + box.height * fy });
  for (const [fx, fy] of [[0.05, 0.75], [0.3, 0.75], [0.3, 0.95], [0.05, 0.95]] as const) {
    const p = at(fx, fy);
    await page.mouse.click(p.x, p.y);
  }
  // close the polygon by clicking the first point again
  const first = at(0.05, 0.75);
  await page.mouse.click(first.x, first.y);
  await expect(list.getByRole('listitem')).toHaveCount(3);

  const name = list.getByRole('textbox', { name: 'Zone name' }).nth(2);
  await name.fill('Main door');
  await list.getByRole('combobox', { name: 'Type' }).nth(2).selectOption('door');

  // undo the kind change, redo it via keyboard
  await page.getByTestId('zone-canvas').click({ position: { x: 5, y: 5 } });
  await page.keyboard.press('Control+z');
  await expect(list.getByRole('combobox', { name: 'Type' }).nth(2)).toHaveValue('counter');
  await page.keyboard.press('Control+Shift+z');
  await expect(list.getByRole('combobox', { name: 'Type' }).nth(2)).toHaveValue('door');

  await page.getByTestId('save-zones').click();
  await expect(page.getByText(/Zones saved \(version 4\)/)).toBeVisible();
  await expect(page.getByText('v4')).toBeVisible();

  // restore v3 (two zones)
  await page.getByRole('listitem').filter({ hasText: 'v3' }).getByRole('button', { name: 'Restore' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Restore' }).click();
  await expect(page.getByText(/Restored\. Now at version 5/)).toBeVisible();
  await expect(page.getByTestId('zone-list').getByRole('listitem')).toHaveCount(2);
});

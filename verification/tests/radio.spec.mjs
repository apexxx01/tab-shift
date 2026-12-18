import { expect, test } from '@playwright/test';

test('a keyboard user reaches, selects and submits an initially empty radio group', async ({ page }, testInfo) => {
  await page.goto('/');
  const email = page.getByRole('radio', { name: 'Email' });
  const phone = page.getByRole('radio', { name: 'Phone' });
  const submit = page.getByRole('button', { name: 'Submit' });

  await expect(email).toHaveAttribute('aria-checked', 'false');
  await expect(phone).toHaveAttribute('aria-checked', 'false');

  await page.keyboard.press('Tab');
  await expect(page.getByRole('textbox', { name: 'Contact name' })).toBeFocused();
  await page.keyboard.press('Tab');

  const afterTab = await page.evaluate(() => ({
    activeText: document.activeElement?.textContent?.trim(),
    activeTag: document.activeElement?.tagName,
    activeRole: document.activeElement?.getAttribute('role'),
    radioTabIndices: Array.from(document.querySelectorAll('[role=radio]'), (radio) => radio.tabIndex),
  }));
  await testInfo.attach('focus-after-tab', {
    body: JSON.stringify(afterTab),
    contentType: 'application/json',
  });
  expect(afterTab, 'Tab from Contact name should reach the first radio')
    .toMatchObject({ activeText: 'Email', activeRole: 'radio' });
  await expect(email).toHaveAttribute('aria-checked', 'false');

  await page.keyboard.press('ArrowDown');
  await expect(phone).toBeFocused();
  await expect(phone).toHaveAttribute('aria-checked', 'true');
  await expect(email).toHaveAttribute('aria-checked', 'false');

  await page.keyboard.press('Tab');
  await expect(submit).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('status')).toHaveText('Submitted');
  await expect(page.getByTestId('submitted-method')).toHaveText('phone');
});

test('the pointer path still selects and submits the same value', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('radio', { name: 'Phone' }).click();
  await page.getByRole('button', { name: 'Submit' }).click();
  await expect(page.getByRole('status')).toHaveText('Submitted');
  await expect(page.getByTestId('submitted-method')).toHaveText('phone');
});

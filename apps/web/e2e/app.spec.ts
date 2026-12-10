import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';

const PASSWORD = 'correct horse battery';
let userCount = 0;

/** Creates a fresh account through the login page and waits for the app. */
async function signUp(page: Page): Promise<string> {
  userCount += 1;
  const username = `user${Date.now()}${userCount}`;
  await page.goto('/');
  await page.getByRole('button', { name: 'Create an account' }).click();
  await page.getByLabel('Username').fill(username);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page.getByRole('heading', { name: 'Today', exact: true })).toBeVisible();
  return username;
}

async function addGoal(page: Page, title: string) {
  await page.goto('/goals');
  await page.getByLabel('New goal').fill(title);
  await page.getByRole('button', { name: 'Add goal' }).click();
  await expect(page.getByText(title)).toBeVisible();
}

async function addTodayTask(page: Page, title: string, goal: string) {
  await page.goto('/');
  await page.getByLabel('New task for today').fill(title);
  await page.getByLabel('Goal', { exact: true }).selectOption({ label: goal });
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(page.locator('.task', { hasText: title })).toBeVisible();
}

test('requires login and rejects wrong passwords', async ({ page }) => {
  const username = await signUp(page);
  await page.getByRole('link', { name: 'Settings' }).click();
  await page.getByRole('button', { name: 'Sign out' }).click();

  await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible();
  await page.getByLabel('Username').fill(username);
  await page.getByLabel('Password').fill('wrong password');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByText('Invalid username or password')).toBeVisible();

  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('link', { name: 'Today' })).toBeVisible();
});

test('plan a goal, focus on a task, and review the week', async ({ page }) => {
  await signUp(page);
  await addGoal(page, 'Launch portal');
  await addTodayTask(page, 'Write API spec', 'Launch portal');

  // Week planner: the task sits in today's column; drag it to the backlog and back.
  await page.getByRole('link', { name: 'Week' }).click();
  const card = page.locator('.card-task', { hasText: 'Write API spec' });
  const backlog = page.locator('[data-column="backlog"]');
  await card.hover();
  await page.mouse.down();
  const box = (await backlog.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + 60, { steps: 10 });
  await page.mouse.up();
  await expect(backlog.locator('.card-task', { hasText: 'Write API spec' })).toBeVisible();
  // dnd-kit swallows clicks for 50 ms after a drop.
  await page.waitForTimeout(100);

  // Re-schedule for today through the editor, then focus.
  await backlog.locator('.card-task', { hasText: 'Write API spec' }).click();
  const today = await page.evaluate(() => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  });
  await page.getByLabel('Day').fill(today);
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('dialog')).toBeHidden();

  await page.keyboard.press('f');
  await expect(page.locator('.focus-title')).toHaveText('Write API spec');
  await page.getByRole('button', { name: /Start/ }).click();
  await page.waitForTimeout(1500);
  await expect(page.locator('.clock')).not.toHaveText('00:00:00');
  await page.keyboard.press('ControlOrMeta+Enter');
  await expect(page.getByText('Nothing to focus on')).toBeVisible();

  await page.getByRole('link', { name: 'Review' }).click();
  await expect(page.locator('.bar-row', { hasText: 'Launch portal' })).toBeVisible();
  await expect(page.getByRole('listitem').filter({ hasText: 'Write API spec' })).toBeVisible();
  await page.getByLabel('Reflection').fill('Good week.');
  await page.getByRole('button', { name: 'Save review' }).click();
  await expect(page.getByText('Saved')).toBeVisible();
});

test('command menu and shortcuts', async ({ page }) => {
  await signUp(page);
  await page.keyboard.press('ControlOrMeta+k');
  await page.getByPlaceholder('Type a command').fill('week');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/week$/);

  await page.keyboard.press('n');
  await page.getByPlaceholder('What needs doing?').fill('From shortcut');
  await page.keyboard.press('Enter');
  await expect(page.locator('[data-column="backlog"]').getByText('From shortcut')).toBeVisible();
});

test('works offline after first load', async ({ page, context }) => {
  await signUp(page);
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload();
  await addTodayTask(page, 'Offline task', 'No goal');

  await context.setOffline(true);
  await page.reload();
  await expect(page.locator('.task', { hasText: 'Offline task' })).toBeVisible();
  await context.setOffline(false);
});

test('syncs between two devices through the server', async ({ browser }) => {
  const laptop = await (await browser.newContext()).newPage();
  const username = await signUp(laptop);
  await addTodayTask(laptop, 'Synced task', 'No goal');
  await expect(laptop.getByRole('link', { name: '● Synced' })).toBeVisible();

  const phone = await (await browser.newContext()).newPage();
  await phone.goto('/');
  await phone.getByLabel('Username').fill(username);
  await phone.getByLabel('Password').fill(PASSWORD);
  await phone.getByRole('button', { name: 'Sign in' }).click();
  await expect(phone.locator('.task', { hasText: 'Synced task' })).toBeVisible();

  // Agent token for Claude: shown once with a ready-made MCP command, listed afterwards.
  await laptop.goto('/settings');
  await laptop.getByRole('button', { name: 'Create agent token' }).click();
  await expect(laptop.locator('code', { hasText: 'MOUNTDONE_TOKEN=mdt_' })).toBeVisible();
  await expect(laptop.getByRole('button', { name: 'Revoke' })).toBeVisible();
});

const { test, expect } = require("@playwright/test");
const { readFile } = require("node:fs/promises");
const previous = [
  { id: "salary", name: "Salary", category: "Income", type: "income", amount: 82000, date: "2026-10-31" },
  { id: "savings", name: "Savings", category: "Savings", type: "savings", amount: 30000, date: "2026-10-01" },
  { id: "expense", name: "Bills", category: "Debt Repayment", type: "expense", amount: 2000, date: "2026-10-01", paid: true },
];
async function setup(page, context, entries = previous) {
  const html = await readFile("index.html", "utf8");
  await context.route("http://127.0.0.1:5510/", route => route.fulfill({ contentType: "text/html", body: html }));
  await page.clock.install({ time: new Date("2026-11-03T12:00:00") });
  await context.route("**/api/config", route => route.fulfill({ json: { configured: false } }));
  await context.addInitScript(entries => {
    const key = "monea-transactions-php-v3";
    if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify(entries));
  }, entries);
  await page.goto("/");
}
const stored = page => page.evaluate(() => JSON.parse(localStorage.getItem("monea-transactions-php-v3")));
test("copies all types once and preserves independent edits and deletions", async ({ page, context }) => {
  await setup(page, context);
  await expect.poll(async () => (await stored(page)).transactions?.length).toBe(6);
  const copies = (await stored(page)).transactions.filter(item => item.date === "2026-11-01");
  expect(copies.map(item => item.type)).toEqual(["income", "savings", "expense"]);
  expect(copies.every(item => !previous.some(old => old.id === item.id) && item.paid === false)).toBe(true);
  await page.reload();
  await expect(page.locator("#balance-value")).toContainText("50,000.00");
  expect((await stored(page)).transactions).toHaveLength(6);
  await page.evaluate(() => {
    const key = "monea-transactions-php-v3";
    const saved = JSON.parse(localStorage.getItem(key));
    saved.transactions.find(item => item.date === "2026-11-01" && item.type === "income").amount = 90000;
    localStorage.setItem(key, JSON.stringify(saved));
  });
  await page.reload();
  await expect(page.locator("#balance-value")).toContainText("58,000.00");
  expect((await stored(page)).transactions.find(item => item.id === "salary").amount).toBe(82000);
  await page.evaluate(() => {
    const key = "monea-transactions-php-v3";
    const saved = JSON.parse(localStorage.getItem(key));
    saved.transactions = saved.transactions.filter(item => !item.date.startsWith("2026-11"));
    localStorage.setItem(key, JSON.stringify(saved));
  });
  await page.reload();
  await expect(page.locator("#balance-value")).toContainText("0.00");
  expect((await stored(page)).transactions).toHaveLength(3);
});
test("leaves populated and historical months unchanged", async ({ page, context }) => {
  await setup(page, context, [...previous, { ...previous[2], id: "existing", date: "2026-11-02", paid: false }]);
  await expect.poll(async () => (await stored(page)).carriedMonths).toEqual(["2026-11"]);
  expect((await stored(page)).transactions).toHaveLength(4);
  await page.locator("#month-picker").fill("2026-09");
  await expect(page.locator("#income-total")).toContainText("0.00");
  expect((await stored(page)).transactions).toHaveLength(4);
});

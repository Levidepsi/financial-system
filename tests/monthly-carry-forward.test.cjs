const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFile } = require("node:fs/promises");
const { PGlite } = require("@electric-sql/pglite");

test("account carry-forward is atomic and cannot recreate deleted copies", async () => {
  const db = new PGlite();
  const user = "11111111-1111-4111-8111-111111111111";
  try {
    await db.exec("create schema auth; create table auth.users(id uuid primary key); create role anon; create role authenticated; create role service_role bypassrls;");
    for (const name of ["001_accounts_and_billing", "002_category_limits", "003_free_access", "006_monthly_carry_forward"]) {
      await db.exec(await readFile(`supabase/migrations/${name}.sql`, "utf8"));
    }
    await db.query("insert into auth.users values ($1)", [user]);
    await db.query("insert into public.monea_accounts(user_id) values ($1)", [user]);
    const entries = ["income", "expense", "savings"].map((type, i) => ({ id: `old-${i}`, type, name: type,
      category: type === "savings" ? "Savings" : type === "income" ? "Income" : "Debt Repayment",
      amount: 100, date: "2026-12-31", paid: true }));
    const save = async (revision, transactions) => (await db.query("select monea_save_transactions($1, $2, $3) as result", [user, revision, JSON.stringify(transactions)])).rows[0].result;
    const carry = async revision => (await db.query("select monea_carry_forward($1, $2, '2027-01') as result", [user, revision])).rows[0].result;
    await save(0, entries);
    const first = await carry(1);
    assert.equal(first.transactions.length, 6);
    const copies = first.transactions.slice(3);
    assert.ok(copies.every(item => item.date === "2027-01-01" && !item.paid && !entries.some(old => old.id === item.id)));
    assert.deepEqual(await carry(first.revision), first);
    await assert.rejects(carry(1), /REVISION_CONFLICT/);
    const edited = first.transactions.map(item => item.id === copies[0].id ? { ...item, amount: 200 } : item);
    const changed = await save(first.revision, edited);
    assert.equal(changed.transactions[0].amount, 100);
    const deleted = await save(changed.revision, entries);
    assert.equal((await carry(deleted.revision)).transactions.length, 3);
    await db.exec("set role authenticated");
    await assert.rejects(carry(deleted.revision), /permission denied/);
  } finally { await db.close(); }
});

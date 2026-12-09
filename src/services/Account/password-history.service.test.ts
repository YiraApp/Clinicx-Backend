import { test } from "node:test";
import assert from "node:assert/strict";
import bcrypt from "bcrypt";
import {
    assertPasswordNotReused,
    rememberReplacedPassword,
    previousPasswordHashes,
    PASSWORD_HISTORY_DEPTH,
    PASSWORD_REUSED_MESSAGE,
    type HistoryQuery,
} from "./password-history.service.js";
import { PasswordPolicyError } from "../../utils/password-policy.js";

const hash = (p: string) => bcrypt.hash(p, 4);
const USER = "6F1C2B9E-0000-4000-8000-000000000001";

/** A stand-in for the PasswordHistory table, newest last. */
function fakeTable(initial: string[] = []) {
    const rows = initial.map((PasswordHash, i) => ({ Id: i + 1, UserId: USER, PasswordHash }));
    const calls: string[] = [];
    const query: HistoryQuery = async (sql, params) => {
        calls.push(sql.trim().split(/\s+/)[0]);
        if (sql.startsWith("SELECT")) return rows.slice().reverse().slice(0, params[1] as number);
        if (sql.startsWith("INSERT")) { rows.push({ Id: rows.length + 1, UserId: params[0] as string, PasswordHash: params[1] as string }); return []; }
        if (sql.startsWith("DELETE")) { const keep = rows.slice(-(params[1] as number)); rows.splice(0, rows.length, ...keep); return []; }
        throw new Error("unexpected SQL");
    };
    return { rows, calls, query };
}

test("an admin reset to the user's current password is refused (WASA 8 Dec 2026, finding 12)", async () => {
    const user = { Id: USER, PasswordHash: await hash("Clinic@Pass91") };
    await assert.rejects(assertPasswordNotReused(user, "Clinic@Pass91", fakeTable().query), (e: any) =>
        e instanceof PasswordPolicyError && e.message === PASSWORD_REUSED_MESSAGE);
});

test("a password from the history is refused, a new one is accepted", async () => {
    const table = fakeTable([await hash("Older@Pass72"), await hash("Recent@Pass83")]);
    const user = { Id: USER, PasswordHash: await hash("Current@Pass94") };
    await assert.rejects(assertPasswordNotReused(user, "Older@Pass72", table.query), PasswordPolicyError);
    await assert.rejects(assertPasswordNotReused(user, "Recent@Pass83", table.query), PasswordPolicyError);
    await assertPasswordNotReused(user, "Brand@New2Pass", table.query);
});

test("the history keeps the replaced passwords, up to the depth, oldest dropped first", async () => {
    const table = fakeTable();
    const used = ["First@Pass11", "Second@Pass22", "Third@Pass33", "Fourth@Pass44", "Fifth@Pass55", "Sixth@Pass66"];
    for (const p of used) await rememberReplacedPassword(USER, await hash(p), table.query);
    assert.equal(table.rows.length, PASSWORD_HISTORY_DEPTH - 1);
    const kept = await previousPasswordHashes(USER, table.query);
    assert.equal(kept.length, PASSWORD_HISTORY_DEPTH - 1);
    // Newest first; the two oldest fell out
    assert.ok(await bcrypt.compare("Sixth@Pass66", kept[0]));
    assert.ok(!(await Promise.all(kept.map((h) => bcrypt.compare("First@Pass11", h)))).some(Boolean));
    assert.ok(!(await Promise.all(kept.map((h) => bcrypt.compare("Second@Pass22", h)))).some(Boolean));
});

test("a user with no password yet, or no history, is not blocked", async () => {
    await assertPasswordNotReused({ Id: USER, PasswordHash: null }, "Brand@New2Pass", fakeTable().query);
    const table = fakeTable();
    await rememberReplacedPassword(USER, null, table.query);
    assert.deepEqual(table.calls, []);
});

test("a database error does not block the change, and the current password is still compared", async () => {
    const broken: HistoryQuery = async () => { throw new Error("Invalid object name 'PasswordHistory'"); };
    const user = { Id: USER, PasswordHash: await hash("Current@Pass94") };
    const logged = console.error;
    console.error = () => {};
    try {
        await assertPasswordNotReused(user, "Brand@New2Pass", broken);
        await assert.rejects(assertPasswordNotReused(user, "Current@Pass94", broken), PasswordPolicyError);
        await rememberReplacedPassword(USER, user.PasswordHash, broken);
    } finally {
        console.error = logged;
    }
});

test("the queries are parameterised: the user id and hash never sit in the SQL text", async () => {
    const seen: { sql: string; params: unknown[] }[] = [];
    const query: HistoryQuery = async (sql, params) => { seen.push({ sql, params }); return []; };
    const h = await hash("Older@Pass72");
    await rememberReplacedPassword(USER, h, query);
    await previousPasswordHashes(USER, query);
    for (const { sql, params } of seen) {
        assert.ok(!sql.includes(USER) && !sql.includes(h));
        assert.equal(params[0], USER);
    }
});

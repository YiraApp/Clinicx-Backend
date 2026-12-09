import { test } from "node:test";
import assert from "node:assert/strict";
import { createCheckEmailGuard, type UserSaveChecks } from "./user-save-guard.js";
import { ATTEMPT_RULES, createAttemptLimiter } from "./security.middleware.js";

/** POST /api/users/check-email: what a signed-out visitor may learn (WASA 8 Dec 2026, finding 4 re-test). */

const OWN = "cccccccc-0000-0000-0000-000000000001";
const OWN_CHILD = "cccccccc-0000-0000-0000-000000000002";
const STRANGER = "cccccccc-0000-0000-0000-000000000003";
const MOBILE = "9000000011";

const users: Record<string, { Id: string; ParentUserId?: string | null; PhoneNumber?: string | null }> = {
    [OWN]: { Id: OWN, PhoneNumber: MOBILE },
    [OWN_CHILD]: { Id: OWN_CHILD, ParentUserId: OWN, PhoneNumber: `+91 ${MOBILE}` },
    [STRANGER]: { Id: STRANGER, PhoneNumber: "9000000099" },
};

const checks: UserSaveChecks = {
    // "good" is a valid, active access token; "revoked" verifies but is revoked; anything else is invalid.
    verify: (token) => (token === "good" || token === "revoked" ? ({ userId: OWN } as any) : null),
    isActiveToken: async (token) => token === "good",
    roleNamesOf: async () => ["Patient"],
    roleNameOfId: async () => null,
    findUser: async (id) => users[id] ?? null,
    findPrimaryByPhone: async () => null,
    findPrimaryByEmail: async () => null,
    // "ok:<mobile>" stands for a valid lookup token proving <mobile>.
    verifyLookup: (token, phone) => {
        if (typeof token !== "string" || !token.startsWith("ok:")) return null;
        const mobile = token.slice(3);
        return String(phone ?? "").replace(/\D/g, "").slice(-10) === mobile ? mobile : null;
    },
};

const run = async (body: any, authorization?: string) => {
    const req: any = { headers: authorization ? { authorization } : {}, body };
    const res: any = {
        statusCode: 200,
        status(code: number) { this.statusCode = code; return this; },
        json() { return this; },
    };
    let nextCalled = false;
    await createCheckEmailGuard(checks)(req, res, () => { nextCalled = true; });
    return { body: req.body, status: res.statusCode, nextCalled };
};

const hints = { email: "someone@example.test", phone: MOBILE, userId: OWN, parentUserId: OWN, isDependent: true };

test("signed out without the OTP proof: only the email is checked, every hint is dropped", async () => {
    const { body, nextCalled } = await run({ ...hints });
    assert.equal(nextCalled, true);
    assert.deepEqual(body, { email: "someone@example.test" });
});

test("a lookup token for another mobile counts as no token", async () => {
    const { body } = await run({ ...hints, lookupToken: "ok:9000000099" });
    assert.deepEqual(body, { email: "someone@example.test" });
});

test("a made-up lookup token counts as no token", async () => {
    const { body } = await run({ ...hints, lookupToken: "forged" });
    assert.deepEqual(body, { email: "someone@example.test" });
});

test("with the OTP proof, the hints for profiles on that mobile are kept", async () => {
    const { body, nextCalled } = await run({ ...hints, userId: OWN_CHILD, lookupToken: `ok:${MOBILE}` });
    assert.equal(nextCalled, true);
    assert.deepEqual(body, { email: "someone@example.test", phone: MOBILE, userId: OWN_CHILD, parentUserId: OWN, isDependent: true });
});

test("with the OTP proof, a profile on another mobile is dropped", async () => {
    const { body } = await run({ ...hints, userId: STRANGER, parentUserId: STRANGER, lookupToken: `ok:${MOBILE}` });
    assert.deepEqual(body, { email: "someone@example.test", phone: MOBILE, isDependent: true });
});

test("with the OTP proof, an unknown profile id is dropped", async () => {
    const { body } = await run({ email: "someone@example.test", phone: MOBILE, userId: "cccccccc-0000-0000-0000-00000000ffff", lookupToken: `ok:${MOBILE}` });
    assert.deepEqual(body, { email: "someone@example.test", phone: MOBILE });
});

test("the lookup token never reaches the service", async () => {
    const { body } = await run({ ...hints, lookupToken: `ok:${MOBILE}` });
    assert.equal("lookupToken" in body, false);
});

test("signed in with a valid token: as before, hints kept", async () => {
    const { body, nextCalled } = await run({ ...hints, userId: STRANGER }, "Bearer good");
    assert.equal(nextCalled, true);
    assert.deepEqual(body, { ...hints, userId: STRANGER });
});

test("an invalid or revoked access token gets 401, never the signed-out answer", async () => {
    const invalid = await run({ ...hints }, "Bearer nonsense");
    assert.equal(invalid.status, 401);
    assert.equal(invalid.nextCalled, false);
    const revoked = await run({ ...hints }, "Bearer revoked");
    assert.equal(revoked.status, 401);
    assert.equal(revoked.nextCalled, false);
});

test("a missing body is treated as an empty one", async () => {
    const { body, nextCalled } = await run(undefined);
    assert.equal(nextCalled, true);
    assert.deepEqual(body, {});
});

test("check-email is limited to 30 per IP in 15 minutes", async () => {
    const rule = ATTEMPT_RULES.find((r) => r.paths.includes("/api/users/check-email"));
    assert.ok(rule, "a rule covers check-email");
    assert.equal(rule.perIp, 30);
    assert.equal(rule.windowMs, 15 * 60_000);

    const limiter = createAttemptLimiter(ATTEMPT_RULES, () => 1_000_000);
    const statuses: number[] = [];
    for (let i = 0; i < 31; i++) {
        const req: any = { method: "POST", path: "/api/users/check-email", headers: { "x-forwarded-for": "203.0.113.7:5000" }, body: { email: `a${i}@example.test` } };
        const res: any = { statusCode: 200, setHeader() {}, status(code: number) { this.statusCode = code; return this; }, json() { return this; } };
        limiter(req, res, () => {});
        statuses.push(res.statusCode);
    }
    assert.equal(statuses.filter((s) => s === 200).length, 30);
    assert.equal(statuses[30], 429);
});

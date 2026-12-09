import { test } from "node:test";
import assert from "node:assert/strict";
import { createUserSaveGuard, type UserSaveChecks } from "./user-save-guard.js";

/** Signed out with a patient lookup token: the profiles on the verified number only. */

const PATIENT_ROLE_ID = "4fc67429-28ae-4106-93ef-436228282ed0";
const PRIMARY = "bbbbbbbb-0000-0000-0000-000000000001";
const CHILD = "bbbbbbbb-0000-0000-0000-000000000002";
const STRANGER = "bbbbbbbb-0000-0000-0000-000000000003";

const users: Record<string, { Id: string; ParentUserId?: string | null; PhoneNumber?: string | null }> = {
    [PRIMARY]: { Id: PRIMARY, PhoneNumber: "9908875796" },
    [CHILD]: { Id: CHILD, ParentUserId: PRIMARY, PhoneNumber: "9908875796" },
    [STRANGER]: { Id: STRANGER, PhoneNumber: "9000000004" },
};
const primaryByPhone: Record<string, string> = { "9908875796": PRIMARY, "9000000004": STRANGER };

const checks: UserSaveChecks = {
    verify: () => null,
    isActiveToken: async () => true,
    roleNamesOf: async () => ["Patient"],
    roleNameOfId: async (roleId) => (roleId === PATIENT_ROLE_ID ? "Patient" : null),
    findUser: async (id) => users[id] ?? null,
    findPrimaryByPhone: async (phone) => (primaryByPhone[phone] ? users[primaryByPhone[phone]!]! : null),
    findPrimaryByEmail: async () => null,
    // "ok:<mobile>" stands for a valid token proving <mobile>.
    verifyLookup: (token, phone) => {
        if (typeof token !== "string" || !token.startsWith("ok:")) return null;
        const mobile = token.slice(3);
        return String(phone ?? "").replace(/\D/g, "").slice(-10) === mobile ? mobile : null;
    },
};

const save = (extra: Record<string, unknown>) => ({
    FirstName: "Test",
    PhoneNumber: "9908875796",
    workspaces: [{ roleId: PATIENT_ROLE_ID, organizationId: 1, hospitalId: 19 }],
    ...extra,
});

const run = async (body: any) => {
    const req: any = { headers: {}, body };
    const res: any = {
        statusCode: 200,
        status(code: number) { this.statusCode = code; return this; },
        json() { return this; },
    };
    let nextCalled = false;
    await createUserSaveGuard(checks)(req, res, () => { nextCalled = true; });
    return { req, res, nextCalled };
};

test("with the OTP proof, a visitor updates their own profile on that number", async () => {
    const { nextCalled, req } = await run(save({ Id: PRIMARY, lookupToken: "ok:9908875796" }));
    assert.equal(nextCalled, true);
    assert.equal(req.body.lookupToken, undefined, "the token never reaches the service");
});

test("with the OTP proof, a visitor adds a family member under their own number", async () => {
    const { nextCalled } = await run(save({ ParentUserId: PRIMARY, Relation: "Son", IsPrimary: false, lookupToken: "ok:9908875796" }));
    assert.equal(nextCalled, true);
});

test("the OTP proof for one number never reaches a profile on another", async () => {
    const byId = await run(save({ Id: STRANGER, lookupToken: "ok:9908875796" }));
    assert.equal(byId.res.statusCode, 403);
    assert.equal(byId.nextCalled, false);
    const underStranger = await run(save({ ParentUserId: STRANGER, Relation: "Son", IsPrimary: false, lookupToken: "ok:9908875796" }));
    assert.equal(underStranger.res.statusCode, 403);
});

test("a proof for another number than the request's is no proof: the signed-out rules apply", async () => {
    const { res, nextCalled } = await run(save({ Id: PRIMARY, lookupToken: "ok:9000000004" }));
    assert.equal(res.statusCode, 401);
    assert.equal(nextCalled, false);
});

test("without the OTP proof, an existing number is still refused", async () => {
    const { res } = await run(save({}));
    assert.equal(res.statusCode, 409);
});

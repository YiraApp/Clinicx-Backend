import { test } from "node:test";
import assert from "node:assert/strict";
import { createUserSaveGuard, type UserSaveChecks } from "./user-save-guard.js";

const PATIENT_ROLE_ID = "4fc67429-28ae-4106-93ef-436228282ed0";
const DOCTOR_ROLE_ID = "fe80173f-9db3-4703-84a8-5c23e7cc493c";
const ADMIN = "aaaaaaaa-0000-0000-0000-000000000001";
const FRONT_DESK = "aaaaaaaa-0000-0000-0000-000000000002";
const PATIENT = "aaaaaaaa-0000-0000-0000-000000000003";
const OTHER_PATIENT = "aaaaaaaa-0000-0000-0000-000000000004";
const RELATION = "aaaaaaaa-0000-0000-0000-000000000005";

const roles: Record<string, string[]> = {
    [ADMIN]: ["Hospital Admin"],
    [FRONT_DESK]: ["Front Desk"],
    [PATIENT]: ["Patient"],
    [OTHER_PATIENT]: ["Patient"],
    [RELATION]: ["Patient"],
};
const users: Record<string, { Id: string; ParentUserId?: string | null }> = {
    [ADMIN]: { Id: ADMIN },
    [FRONT_DESK]: { Id: FRONT_DESK },
    [PATIENT]: { Id: PATIENT },
    [OTHER_PATIENT]: { Id: OTHER_PATIENT },
    [RELATION]: { Id: RELATION, ParentUserId: PATIENT },
};
const phones: Record<string, string> = {
    "9000000002": FRONT_DESK,
    "9000000003": PATIENT,
    "9000000004": OTHER_PATIENT,
};

const checks: UserSaveChecks = {
    verify: (token) => {
        const [, userId] = token.split(":");
        return token.startsWith("valid:") && userId ? { userId } : null;
    },
    isActiveToken: async () => true,
    roleNamesOf: async (userId) => roles[userId] ?? [],
    roleNameOfId: async (roleId) => (roleId === PATIENT_ROLE_ID ? "Patient" : roleId === DOCTOR_ROLE_ID ? "Provider" : null),
    findUser: async (id) => users[id] ?? null,
    findPrimaryByPhone: async (phone) => (phones[phone] ? users[phones[phone]!]! : null),
    findPrimaryByEmail: async () => null,
};

const patientSave = (extra: Record<string, unknown> = {}) => ({
    FirstName: "Test",
    LastName: "Patient",
    PhoneNumber: "9000000099",
    workspaces: [{ roleId: PATIENT_ROLE_ID, organizationId: 18, hospitalId: 20 }],
    preserveExistingRoles: true,
    revokeTokens: false,
    ...extra,
});

const run = async (body: any, callerId?: string, token?: string) => {
    const headers: Record<string, string> = {};
    if (token) headers.authorization = `Bearer ${token}`;
    else if (callerId) headers.authorization = `Bearer valid:${callerId}`;
    const req: any = { headers, body };
    const res: any = {
        statusCode: 200,
        body: null,
        status(code: number) { this.statusCode = code; return this; },
        json(payload: unknown) { this.body = payload; return this; },
    };
    let nextCalled = false;
    await createUserSaveGuard(checks)(req, res, () => { nextCalled = true; });
    return { req, res, nextCalled };
};

test("front desk registers a new patient (the 403 the WASA build gave)", async () => {
    const { nextCalled, res } = await run(patientSave(), FRONT_DESK);
    assert.equal(res.statusCode, 200);
    assert.equal(nextCalled, true);
});

test("front desk updates an existing patient found by phone", async () => {
    const { nextCalled } = await run(patientSave({ PhoneNumber: "9000000003" }), FRONT_DESK);
    assert.equal(nextCalled, true);
});

test("front desk adds a family member under a staff member's phone (a new user, the staff account is untouched)", async () => {
    const { nextCalled } = await run(patientSave({ PhoneNumber: "9000000002", Relation: "Relation", ParentUserId: FRONT_DESK }), FRONT_DESK);
    assert.equal(nextCalled, true);
});

test("front desk cannot change a staff account, by phone or by id", async () => {
    const byPhone = await run(patientSave({ PhoneNumber: "9000000002" }), FRONT_DESK);
    assert.equal(byPhone.res.statusCode, 403);
    assert.equal(byPhone.nextCalled, false);
    const byId = await run(patientSave({ Id: ADMIN }), FRONT_DESK);
    assert.equal(byId.res.statusCode, 403);
});

test("front desk cannot give a staff role", async () => {
    const { res, nextCalled } = await run(patientSave({ workspaces: [{ roleId: DOCTOR_ROLE_ID, organizationId: 18 }] }), FRONT_DESK);
    assert.equal(res.statusCode, 403);
    assert.equal(nextCalled, false);
    const byName = await run(patientSave({ workspaces: [{ roleId: "Hospital Admin", organizationId: 18 }] }), FRONT_DESK);
    assert.equal(byName.res.statusCode, 403);
    const topLevel = await run(patientSave({ RoleId: DOCTOR_ROLE_ID }), FRONT_DESK);
    assert.equal(topLevel.res.statusCode, 403);
});

test("everyone but the admins loses the password, status and role-removal fields", async () => {
    const { req, nextCalled } = await run(patientSave({ Password: "x", Status: false, preserveExistingRoles: false, revokeTokens: true }), FRONT_DESK);
    assert.equal(nextCalled, true);
    assert.equal("Password" in req.body, false);
    assert.equal("Status" in req.body, false);
    assert.equal(req.body.preserveExistingRoles, true);
    assert.equal(req.body.revokeTokens, false);
});

test("admins keep full access", async () => {
    const { req, nextCalled } = await run(patientSave({ Id: FRONT_DESK, Password: "x", workspaces: [{ roleId: DOCTOR_ROLE_ID }] }), ADMIN);
    assert.equal(nextCalled, true);
    assert.equal(req.body.Password, "x");
});

test("signed out: a brand-new patient may register", async () => {
    const { nextCalled } = await run(patientSave({ Relation: "Admin", IsPrimary: true, RoleId: PATIENT_ROLE_ID }));
    assert.equal(nextCalled, true);
});

test("signed out: an existing account is never changed", async () => {
    const byPhone = await run(patientSave({ PhoneNumber: "9000000003" }));
    assert.equal(byPhone.res.statusCode, 409);
    assert.equal(byPhone.nextCalled, false);
    const byId = await run(patientSave({ Id: PATIENT }));
    assert.equal(byId.res.statusCode, 401);
    const staffPhone = await run(patientSave({ PhoneNumber: "9000000002" }));
    assert.equal(staffPhone.res.statusCode, 409);
});

test("signed out: no one is added under another account", async () => {
    const { res, nextCalled } = await run(patientSave({ Relation: "Son", ParentUserId: PATIENT }));
    assert.equal(res.statusCode, 401);
    assert.equal(nextCalled, false);
});

test("signed out: a staff role is refused", async () => {
    const { res } = await run(patientSave({ workspaces: [{ roleId: "Yira System Admin" }] }));
    assert.equal(res.statusCode, 403);
});

test("a signed-in patient may change themselves and add or change their own family", async () => {
    assert.equal((await run(patientSave({ PhoneNumber: "9000000003" }), PATIENT)).nextCalled, true);
    assert.equal((await run(patientSave({ Relation: "Son", ParentUserId: PATIENT }), PATIENT)).nextCalled, true);
    assert.equal((await run(patientSave({ Id: RELATION, Relation: "Son", ParentUserId: PATIENT }), PATIENT)).nextCalled, true);
});

test("a signed-in patient cannot change someone else or add to their account", async () => {
    assert.equal((await run(patientSave({ PhoneNumber: "9000000004" }), PATIENT)).res.statusCode, 403);
    assert.equal((await run(patientSave({ Id: OTHER_PATIENT }), PATIENT)).res.statusCode, 403);
    assert.equal((await run(patientSave({ Relation: "Son", ParentUserId: OTHER_PATIENT }), PATIENT)).res.statusCode, 403);
});

test("a stale token gets 401 so the app refreshes it, not the signed-out rules", async () => {
    const { res, nextCalled } = await run(patientSave(), undefined, "expired-token");
    assert.equal(res.statusCode, 401);
    assert.equal(nextCalled, false);
});

test("an unknown id is refused before the service runs", async () => {
    const { res } = await run(patientSave({ Id: "aaaaaaaa-0000-0000-0000-00000000ffff" }), FRONT_DESK);
    assert.equal(res.statusCode, 404);
});

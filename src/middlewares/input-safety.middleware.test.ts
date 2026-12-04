import { test } from "node:test";
import assert from "node:assert/strict";
import { inputSafetyMiddleware, withTextCheck, findBlockedText, fieldLabel } from "./input-safety.middleware.js";

type Handler = (req: any, res: any, next: (err?: unknown) => void) => unknown;

const run = (url: string, body: unknown, query: Record<string, unknown> = {}, handler: Handler = inputSafetyMiddleware) => {
    const req: any = { originalUrl: url, url, body, query };
    const res: any = {
        statusCode: 200,
        body: null,
        status(code: number) { this.statusCode = code; return this; },
        json(b: unknown) { this.body = b; return this; },
    };
    let nextCalled = false;
    handler(req, res, () => { nextCalled = true; });
    return { res, nextCalled };
};

test("the WASA payloads are refused in any text field", () => {
    for (const payload of [
        "<script>alert('xss')</script>",
        "\"><img src=x onerror=alert('xss');>",
        "<h1>Testing</h1>",
        "Bangalore\"><img src=x onerror=alert(1)>",
        "a > b",
    ]) {
        const { res, nextCalled } = run("/api/prescriptions", { notes: payload });
        assert.equal(res.statusCode, 400, payload);
        assert.equal(nextCalled, false, payload);
        assert.match(res.body.message, /^Notes can't contain < or >/);
    }
});

test("hospital and organization names, codes and contact fields refuse < > ( )", () => {
    const hospital = run("/api/hospitals/createhospital", { Name: "Apollo (Main)", HospitalCode: "H1" });
    assert.equal(hospital.res.statusCode, 400);
    assert.equal(hospital.res.body.message, "Name can't contain < > ( ).");
    assert.equal(hospital.res.body.field, "Name");

    const code = run("/api/hospitals/updatehospital", { Name: "Apollo", HospitalCode: "(\"><img src=x onerror=alert('xss');>)" });
    assert.equal(code.res.body.message, "Hospital code can't contain < > ( ).");

    const org = run("/api/organizations/createorg", { Name: "Yira", user: { FirstName: "Ravi (Admin)" } });
    assert.equal(org.res.body.message, "First name can't contain < > ( ).");
    assert.equal(org.res.body.field, "user.FirstName");

    for (const [key, value] of [["phoneNumber", "(91) 99999"], ["email", "a(b)@x.com"], ["City", "Kaimur (Bhabua)"], ["pincode", "500(081"], ["lastName", "Rao)"]]) {
        const r = run("/api/patients/register", { [key]: value });
        assert.equal(r.res.statusCode, 400, key);
    }
});

test("brackets stay allowed in clinical text, food names, addresses and lab tests", () => {
    for (const [url, body] of [
        ["/api/prescriptions", { medications: [{ medication: "Paracetamol 500mg", frequencyType: "1-0-1 (Twice daily)", instructions: "(after food)" }] }],
        ["/api/diet/foods", { name: "Dal (lentils)", servingSize: "1 cup (200 g)" }],
        ["/api/hospitals/createhospital", { Name: "Apollo", Address: "Plot 12 (Near Bus Stand)" }],
        ["/api/hospitals/5/lab-tests", { name: "CBC (Complete Blood Count)" }],
        ["/api/providers/update", { firstName: "Ravi", qualification: "MBBS, MD (General Medicine)" }],
    ] as const) {
        const { res, nextCalled } = run(url, body);
        assert.equal(res.statusCode, 200, url);
        assert.equal(nextCalled, true, url);
    }
});

test("a comparison before a number is allowed, as in lab values", () => {
    for (const value of ["<5", ">59", ">= 60", "< 0.5", "<=5.7%", "HbA1c <5.7 normal", "eGFR >-1"]) {
        const { nextCalled } = run("/api/medical-records", { referenceRange: value });
        assert.equal(nextCalled, true, value);
    }
    assert.equal(run("/api/medical-records", { referenceRange: "<5><script>" }).res.statusCode, 400);
});

test("passwords, ABDM callbacks and webhooks are not checked", () => {
    assert.equal(run("/api/auth/login", { identity: "9999999999", password: "Pa<ss>(1)" }).nextCalled, true);
    assert.equal(run("/api/users/updatePassword", { userId: "1", newPassword: "<x>(y)" }).nextCalled, true);
    assert.equal(run("/api/v3/hip/health-information/request", { narrative: "<div xmlns=\"http://www.w3.org/1999/xhtml\">x</div>" }).nextCalled, true);
    assert.equal(run("/api/webhooks/medsense?token=t", { result: "<b>x</b>" }).nextCalled, true);
    assert.equal(run("/api/payments/webhook", { note: "<b>x</b>" }).nextCalled, true);
});

test("query strings get the free-text rule", () => {
    assert.equal(run("/api/hospitals", {}, { search: "<script>alert(1)</script>" }).res.statusCode, 400);
    assert.equal(run("/api/hospitals", {}, { search: "Apollo (Main)" }).nextCalled, true);
});

test("the mobile API is checked too", () => {
    assert.equal(run("/v1/api/auth/patient/profile", { firstName: "<b>Ravi</b>" }).res.statusCode, 400);
    assert.equal(run("/v1/api/users/updateUser", { name: "Ravi (Son)" }).res.statusCode, 400);
});

test("multipart text fields are checked after multer fills the body", () => {
    const fakeMulter = (req: any, _res: any, next: (err?: unknown) => void) => { req.body = { description: "<img src=x onerror=alert(1)>" }; next(); };
    const r = run("/api/medical-documents/upload", undefined, {}, withTextCheck(fakeMulter as any));
    assert.equal(r.res.statusCode, 400);
    assert.equal(r.res.body.message, "Description can't contain < or > (only before a number, like <5).");

    const ok = (req: any, _res: any, next: (err?: unknown) => void) => { req.body = { description: "X-ray (chest)" }; next(); };
    assert.equal(run("/api/medical-documents/upload", undefined, {}, withTextCheck(ok as any)).nextCalled, true);
});

test("field labels read naturally", () => {
    assert.equal(fieldLabel("HospitalCode"), "Hospital code");
    assert.equal(fieldLabel("user.FirstName"), "First name");
    assert.equal(fieldLabel("medications[2].instructions"), "Instructions");
    assert.equal(fieldLabel("pin_code"), "Pin code");
    assert.equal(findBlockedText({ a: { b: [{ c: "ok" }] } }, "/api/x"), null);
});

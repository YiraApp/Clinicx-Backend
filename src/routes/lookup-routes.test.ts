import { test } from "node:test";
import assert from "node:assert/strict";
import { userRouter } from "./Account/user.routes.js";
import { otpRouter } from "./Account/otp.routes.js";
import { patientRegistrationRouter } from "./Organizations/patient-registration.routes.js";

/**
 * WASA 8 Dec 2026, finding 4: the account and patient lookups take the mobile number and email in the body only.
 * The GET forms put them in the URL, where browser history, proxies and access logs keep them.
 */

const routes = (router: any) =>
    router.stack.filter((layer: any) => layer.route).map((layer: any) => ({ path: String(layer.route.path), methods: Object.keys(layer.route.methods) }));
const has = (router: any, method: string, path: string) => routes(router).some((r: any) => r.path === path && r.methods.includes(method));

test("checkPrimary is POST only on /api/users, /api/Account and /api/otp", () => {
    for (const router of [userRouter, otpRouter]) {
        assert.equal(has(router, "post", "/checkPrimary"), true);
        assert.equal(routes(router).some((r: any) => r.path.startsWith("/checkPrimary") && r.methods.includes("get")), false);
    }
});

test("quick-check is POST only", () => {
    assert.equal(has(patientRegistrationRouter, "post", "/quick-check"), true);
    assert.equal(has(patientRegistrationRouter, "get", "/quick-check"), false);
});

test("check-email is POST only", () => {
    assert.equal(has(userRouter, "post", "/check-email"), true);
    assert.equal(has(userRouter, "get", "/check-email"), false);
});

test("no GET route on these routers takes a phone number, mobile or email in its path", () => {
    for (const router of [userRouter, otpRouter, patientRegistrationRouter]) {
        for (const r of routes(router).filter((r: any) => r.methods.includes("get"))) {
            assert.doesNotMatch(r.path, /:(phone|phoneNumber|mobile|email)\b/i, `GET ${r.path}`);
        }
    }
});

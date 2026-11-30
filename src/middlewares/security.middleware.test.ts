import { test } from "node:test";
import assert from "node:assert/strict";
import { accountOf, clientIp, createAttemptLimiter, errorHandler, securityHeaders, type AttemptRule } from "./security.middleware.js";
import { legacyUserHeadersAllowed } from "./request-identity.js";

const fakeRes = () => {
    const headers: Record<string, string> = {};
    const res: any = {
        statusCode: 200,
        body: undefined as any,
        setHeader(name: string, value: string) { headers[name.toLowerCase()] = value; },
        status(code: number) { this.statusCode = code; return this; },
        json(body: any) { this.body = body; return this; },
    };
    return { res, headers };
};
const fakeReq = (over: Record<string, any> = {}): any => ({ method: "POST", path: "/", headers: {}, body: {}, secure: false, ip: "10.0.0.1", socket: {}, ...over });

test("API responses may not be framed; /public files keep no framing rule; HSTS only over HTTPS", () => {
    const api = fakeRes();
    securityHeaders(fakeReq({ path: "/api/users/getUsers", headers: { "x-forwarded-proto": "https" } }), api.res, () => {});
    assert.equal(api.headers["x-frame-options"], "DENY");
    assert.equal(api.headers["content-security-policy"], "frame-ancestors 'none'");
    assert.equal(api.headers["x-content-type-options"], "nosniff");
    assert.equal(api.headers["referrer-policy"], "no-referrer");
    assert.match(api.headers["strict-transport-security"]!, /max-age=31536000/);

    const file = fakeRes();
    securityHeaders(fakeReq({ path: "/public/uploads/report.pdf" }), file.res, () => {});
    assert.equal(file.headers["x-frame-options"], undefined);
    assert.equal(file.headers["content-security-policy"], undefined, "the web apps preview these files in their own pages");
    assert.equal(file.headers["x-content-type-options"], "nosniff");
    assert.equal(file.headers["strict-transport-security"], undefined, "plain HTTP gets no HSTS");
});

test("the client IP is the last forwarded address (the one Azure appends) without its port, and the account comes from the usual body fields", () => {
    // A client-sent entry comes first; Azure's front end appends the real address last.
    assert.equal(clientIp(fakeReq({ headers: { "x-forwarded-for": "1.1.1.1, 203.0.113.7:51234" } })), "203.0.113.7");
    assert.equal(clientIp(fakeReq({ headers: { "x-forwarded-for": "203.0.113.7:51234" } })), "203.0.113.7");
    assert.equal(clientIp(fakeReq({ headers: { "x-forwarded-for": "2001:db8::1" } })), "2001:db8::1");
    assert.equal(clientIp(fakeReq({ headers: { "x-forwarded-for": "9.9.9.9, [2001:db8::1]:443" } })), "2001:db8::1");
    assert.equal(clientIp(fakeReq()), "10.0.0.1");
    assert.equal(accountOf({ identity: " 98765-43210 " }), "9876543210");
    assert.equal(accountOf({ email: "Asha@Example.Test" }), "asha@example.test");
    assert.equal(accountOf({ otp: "123456" }), null);
    assert.equal(accountOf(undefined), null);
});

test("attempts past the per-account or per-IP limit get 429 with Retry-After, until the window ends", () => {
    let now = 1_000_000;
    const rules: AttemptRule[] = [{ name: "otp-verify", paths: ["/v1/api/auth/verify_otp"], windowMs: 60_000, perIp: 5, perAccount: 2 }];
    const limiter = createAttemptLimiter(rules, () => now);
    const call = (over: Record<string, any>) => {
        const { res, headers } = fakeRes();
        let passed = false;
        limiter(fakeReq({ path: "/v1/api/auth/verify_otp", ...over }), res, () => { passed = true; });
        return { passed, status: res.statusCode, body: res.body, headers };
    };
    // Per account: 2 attempts for one phone number, then refused.
    assert.ok(call({ body: { identity: "9876543210" } }).passed);
    assert.ok(call({ body: { identity: "9876543210" } }).passed);
    const third = call({ body: { identity: "9876543210" } });
    assert.equal(third.passed, false);
    assert.equal(third.status, 429);
    assert.equal(third.headers["retry-after"], "60");
    assert.match(third.body.message, /Too many attempts/);
    assert.equal(third.body.success, false);
    assert.equal(third.body.status, false, "the mobile app reads status");
    // Per IP: other accounts from the same IP add up to 5 for the window.
    assert.ok(call({ body: { identity: "1111111111" } }).passed);
    assert.ok(call({ body: { identity: "2222222222" } }).passed);
    assert.equal(call({ body: { identity: "3333333333" } }).status, 429, "the 6th attempt from this IP");
    assert.ok(call({ headers: { "x-forwarded-for": "198.51.100.9" }, body: { identity: "4444444444" } }).passed, "another IP is counted apart");
    // Other paths and methods are not limited; the window ends.
    let other = false;
    limiter(fakeReq({ path: "/api/users/getUsers" }), fakeRes().res, () => { other = true; });
    assert.ok(other);
    let get = false;
    limiter(fakeReq({ method: "GET", path: "/v1/api/auth/verify_otp" }), fakeRes().res, () => { get = true; });
    assert.ok(get);
    now += 61_000;
    assert.ok(call({ body: { identity: "9876543210" } }).passed, "a new window starts fresh");
});

test("a client that fakes its own X-Forwarded-For entry still shares one per-IP count", () => {
    const limiter = createAttemptLimiter([{ name: "register", paths: ["/api/auth/register"], windowMs: 60_000, perIp: 3 }], () => 5_000);
    const register = (spoofed: string) => {
        const { res } = fakeRes();
        let passed = false;
        // Same real client (Azure's appended entry), a different invented first entry each time.
        limiter(fakeReq({ path: "/api/auth/register", headers: { "x-forwarded-for": `${spoofed}, 203.0.113.7:40000` } }), res, () => { passed = true; });
        return passed ? 200 : res.statusCode;
    };
    assert.deepEqual(["10.0.0.1", "10.0.0.2", "10.0.0.3", "10.0.0.4"].map(register), [200, 200, 200, 429]);
});

test("errors answer short JSON with no stack trace or error text", () => {
    const answer = (err: any) => {
        const { res } = fakeRes();
        errorHandler(err, fakeReq({ path: "/api/auth/login" }), res, () => {});
        return { status: res.statusCode, body: res.body };
    };
    const parse = Object.assign(new SyntaxError("Unexpected end of JSON input"), { type: "entity.parse.failed", status: 400 });
    assert.deepEqual(answer(parse), { status: 400, body: { success: false, status: false, message: "The request body is not valid JSON." } });
    assert.equal(answer(Object.assign(new Error("too big"), { type: "entity.too.large", status: 413 })).body.message, "The request body is too large.");
    const error = console.error; console.error = () => {};
    try {
        const crash = answer(new Error("ER_BAD_FIELD_ERROR: Unknown column 'x' in /home/site/wwwroot/dist/app.js"));
        assert.equal(crash.status, 500);
        assert.equal(crash.body.message, "Something went wrong. Please try again.");
        assert.doesNotMatch(JSON.stringify(crash.body), /ER_BAD|wwwroot|stack/);
        assert.equal(answer({ status: 999 }).status, 500, "an invalid status becomes 500");
    } finally { console.error = error; }
    let passed: any;
    const { res } = fakeRes();
    res.headersSent = true;
    errorHandler(new Error("late"), fakeReq(), res, (e?: any) => { passed = e; });
    assert.equal(passed?.message, "late", "after headers are sent, Express closes the connection itself");
});

test("a userId + deviceId without a token is no longer taken as that user unless ALLOW_LEGACY_USER_HEADERS=true", () => {
    const original = process.env.ALLOW_LEGACY_USER_HEADERS;
    try {
        delete process.env.ALLOW_LEGACY_USER_HEADERS;
        assert.equal(legacyUserHeadersAllowed(), false);
        process.env.ALLOW_LEGACY_USER_HEADERS = "false";
        assert.equal(legacyUserHeadersAllowed(), false);
        process.env.ALLOW_LEGACY_USER_HEADERS = "true";
        assert.equal(legacyUserHeadersAllowed(), true);
    } finally {
        if (original === undefined) delete process.env.ALLOW_LEGACY_USER_HEADERS;
        else process.env.ALLOW_LEGACY_USER_HEADERS = original;
    }
});

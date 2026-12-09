import { test } from "node:test";
import assert from "node:assert/strict";
import { assertStrongPassword, passwordProblem, PasswordPolicyError } from "./password-policy.js";

test("the reset password Entersoft used, 111111, is refused (WASA 8 Dec 2026, finding 8)", () => {
    assert.throws(() => assertStrongPassword("111111"), PasswordPolicyError);
    assert.match(passwordProblem("111111")!, /at least 8/);
});

test("each part of the rule has its own message", () => {
    assert.match(passwordProblem("")!, /Enter a password/);
    assert.match(passwordProblem("a".repeat(65))!, /at most 64/);
    assert.match(passwordProblem(" Strong#Pa55 ")!, /space/);
    assert.match(passwordProblem("strong#pa55")!, /upper-case/);
    assert.match(passwordProblem("STRONG#PA55")!, /lower-case/);
    assert.match(passwordProblem("Strong#Pass")!, /number/);
    assert.match(passwordProblem("StrongPa55")!, /symbol/);
});

test("common passwords and runs are refused, whatever the case", () => {
    assert.match(passwordProblem("Password@123")!, /too common/);
    assert.match(passwordProblem("ADMIN@123")!, /too common/);
    assert.match(passwordProblem("Xy#1234zz")!, /run/);
    assert.match(passwordProblem("Xy#9876zz")!, /run/);
    assert.match(passwordProblem("Abcd#9z5q")!, /run/);
    assert.match(passwordProblem("Qwer#9z5k")!, /run/);
    assert.match(passwordProblem("Zz#7777kq")!, /run/);
});

test("a password may not contain the person's name, email or mobile number", () => {
    const owner = { email: "ravi.kumar@example.com", phone: "+91 97513 86420", firstName: "Ravi", lastName: "Kumar" };
    assert.match(passwordProblem("Kumar#2580x", owner)!, /name, email or mobile/);
    assert.match(passwordProblem("Qz#386420k", owner)!, /name, email or mobile/);
    assert.equal(passwordProblem("Tulip#Rain58", owner), null);
});

test("good passwords pass", () => {
    assert.equal(passwordProblem("Tulip#Rain58"), null);
    assert.equal(passwordProblem("m0rning-Walk!"), null);
    assertStrongPassword("Gr8!Harbour");
});

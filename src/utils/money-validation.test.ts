import { test } from "node:test";
import assert from "node:assert/strict";
import { assertAmount, assertPercentage, assertPositiveAmount, assertQuantity, MAX_AMOUNT } from "./money-validation.js";

test("a negative price is refused (WASA finding 5: a treatment plan saved at -500)", () => {
    assert.throws(() => assertAmount(-500, "Price"), /Price cannot be negative/);
    assert.throws(() => assertAmount("-0.01", "Price"), /cannot be negative/);
});

test("zero and ordinary prices pass; absurd and non-numeric ones do not", () => {
    assertAmount(0, "Price");
    assertAmount("1499.50", "Price");
    assert.throws(() => assertAmount(MAX_AMOUNT + 1, "Price"), /cannot be more than/);
    assert.throws(() => assertAmount("abc", "Price"), /must be a number/);
    assert.throws(() => assertAmount(Number.NaN, "Price"), /must be a number/);
    assert.throws(() => assertAmount(Infinity, "Price"), /must be a number/);
});

test("an optional field may be left out, a required one may not", () => {
    assertAmount(undefined, "Fee", { optional: true });
    assertAmount(null, "Fee", { optional: true });
    assert.throws(() => assertAmount(undefined, "Amount"), /Amount is required/);
});

test("a payment must be above zero; quantities above zero; percentages 0-100", () => {
    assert.throws(() => assertPositiveAmount(0, "Amount"), /more than zero/);
    assertPositiveAmount(10, "Amount");
    assert.throws(() => assertQuantity(0, "Quantity"), /more than zero/);
    assert.throws(() => assertQuantity(-2, "Quantity"), /cannot be negative/);
    assertQuantity(2, "Quantity");
    assert.throws(() => assertPercentage(120, "GST"), /cannot be more than 100/);
    assert.throws(() => assertPercentage(-5, "GST"), /cannot be negative/);
    assertPercentage(18, "GST");
});

/**
 * Server-side checks for money and quantity fields.
 *
 * WASA (Entersoft, 8 Dec 2026, finding 5): a treatment plan was saved with a price of -500, because nothing
 * on the server checked the amount. Every service that stores a price, fee, discount, quantity or payment
 * amount runs it through these checks, so a negative or absurd value is refused whatever the client sends.
 */

/** The largest single amount accepted (Rs. 1 crore). */
export const MAX_AMOUNT = 10_000_000;

export class MoneyValidationError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "MoneyValidationError";
    }
}

const isBlank = (value: unknown) => value === undefined || value === null || value === "";

/**
 * A money value that must be zero or more and at most MAX_AMOUNT. Blank values pass when `optional`
 * (the field is simply not being set); everything else must be a finite number.
 */
export const assertAmount = (value: unknown, label: string, opts: { optional?: boolean; min?: number; max?: number } = {}): void => {
    if (isBlank(value)) {
        if (opts.optional) return;
        throw new MoneyValidationError(`${label} is required.`);
    }
    const n = typeof value === "number" ? value : Number(value);
    const min = opts.min ?? 0;
    const max = opts.max ?? MAX_AMOUNT;
    if (!Number.isFinite(n)) throw new MoneyValidationError(`${label} must be a number.`);
    if (n < min) throw new MoneyValidationError(min === 0 ? `${label} cannot be negative.` : `${label} must be at least ${min}.`);
    if (n > max) throw new MoneyValidationError(`${label} cannot be more than ${max}.`);
};

/** A positive amount to charge or pay: more than zero. */
export const assertPositiveAmount = (value: unknown, label: string): void => {
    assertAmount(value, label);
    if (Number(value) <= 0) throw new MoneyValidationError(`${label} must be more than zero.`);
};

/** A percentage between 0 and 100 (GST, discount percent). */
export const assertPercentage = (value: unknown, label: string, opts: { optional?: boolean } = {}): void =>
    assertAmount(value, label, { optional: opts.optional ?? true, max: 100 });

/** A quantity: a whole or decimal number above zero, at most 10,000. */
export const assertQuantity = (value: unknown, label: string, opts: { optional?: boolean } = {}): void => {
    if (isBlank(value) && (opts.optional ?? true)) return;
    assertAmount(value, label, { max: 10_000 });
    if (Number(value) <= 0) throw new MoneyValidationError(`${label} must be more than zero.`);
};

/** Bill lines (manual bills and bill edits): price, quantity, discount and GST of each line and of the bill. */
export const assertBillAmounts = (data: { items?: any[]; discountAmount?: unknown; gstPercentage?: unknown }): void => {
    (Array.isArray(data.items) ? data.items : []).forEach((item, i) => {
        const line = `Line ${i + 1}`;
        assertAmount(pickField(item, "unitPrice", "UnitPrice"), `${line} price`);
        assertQuantity(pickField(item, "quantity", "Quantity"), `${line} quantity`);
        assertAmount(pickField(item, "discountAmount", "DiscountAmount"), `${line} discount`, { optional: true });
        assertPercentage(pickField(item, "gstPercentage", "GstPercentage"), `${line} GST`);
    });
    assertAmount(data.discountAmount, "Bill discount", { optional: true });
    assertPercentage(data.gstPercentage, "GST");
};

/** Every consultation fee in a doctor's details, at the top level and per hospital. */
export const assertConsultationFees = (data: any): void => {
    assertAmount(pickField(data, "consultationFee", "ConsultationFee"), "Consultation fee", { optional: true });
    for (const h of Array.isArray(data?.hospitals) ? data.hospitals : []) {
        assertAmount(pickField(h, "consultationFee", "ConsultationFee"), "Consultation fee", { optional: true });
    }
};

/** Treatment plans picked or typed at booking, and the booking discount. */
export const assertBookingAmounts = (data: { customTreatmentPlans?: any[]; discountAmount?: unknown }): void => {
    for (const plan of Array.isArray(data.customTreatmentPlans) ? data.customTreatmentPlans : []) {
        assertAmount(pickField(plan, "amount", "Amount"), "Treatment plan amount");
    }
    assertAmount(data.discountAmount, "Discount", { optional: true });
};

/** The first value present among a record's spellings of a field (PascalCase and camelCase). */
export const pickField = (record: any, ...names: string[]): unknown => {
    for (const name of names) if (record && record[name] !== undefined) return record[name];
    return undefined;
};

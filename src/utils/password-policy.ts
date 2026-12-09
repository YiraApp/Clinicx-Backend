/**
 * The one password rule, checked on the server wherever a password is set: reset by link, reset by OTP (mobile),
 * registration (mobile), a user created by an admin, and an admin setting a user's password.
 *
 * WASA (Entersoft, 8 Dec 2026, finding 8): reset accepted "111111". A password now needs 8 to 64 characters with an
 * upper-case letter, a lower-case letter, a number and a symbol; it may not be a well-known password, a run such as
 * "1234", "abcd" or "1111", or contain the person's name, email or mobile number. A failure is a 400 with the reason.
 */

export const PASSWORD_MIN_LENGTH = 8;
export const PASSWORD_MAX_LENGTH = 64;

/** Shown on forms and in errors. */
export const PASSWORD_RULE_TEXT =
    "Use 8 to 64 characters with an upper-case letter, a lower-case letter, a number and a symbol. Avoid common passwords, runs like 1234 or abcd, and your name, email or mobile number.";

export class PasswordPolicyError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "PasswordPolicyError";
    }
}

/** Passwords seen most often in breach lists, compared case-insensitively. */
const COMMON = new Set([
    "password", "password1", "password12", "password123", "password@123", "password@1", "p@ssw0rd", "p@ssword1", "passw0rd",
    "12345678", "123456789", "1234567890", "87654321", "11111111", "00000000", "qwerty123", "qwertyuiop", "qwerty@123",
    "iloveyou", "iloveyou1", "abc12345", "abcd1234", "abcd@1234", "abc@1234", "abc@123", "admin123", "admin@123", "admin@1234",
    "administrator", "welcome1", "welcome123", "welcome@123", "welcome@1", "letmein1", "changeme", "changeme1", "test@123",
    "test1234", "india@123", "india123", "user@123", "login@123", "pass@123", "hello@123", "demo@123", "master@123",
    "root@123", "default@123", "secret@123", "yira@123", "clinicx@123", "clinic@123", "doctor@123", "hospital@123",
]);

const RUN_LENGTH = 4;
const SEQUENCES = ["0123456789", "abcdefghijklmnopqrstuvwxyz", "qwertyuiop", "asdfghjkl", "zxcvbnm"];

/** A run like "1111", "1234", "4321", "abcd" or "qwer" anywhere in the password. */
const hasRun = (password: string): boolean => {
    const p = password.toLowerCase();
    if (new RegExp(`(.)\\1{${RUN_LENGTH - 1}}`).test(p)) return true;
    for (const seq of SEQUENCES) {
        const rev = [...seq].reverse().join("");
        for (let i = 0; i + RUN_LENGTH <= seq.length; i++) {
            if (p.includes(seq.slice(i, i + RUN_LENGTH)) || p.includes(rev.slice(i, i + RUN_LENGTH))) return true;
        }
    }
    return false;
};

export interface PasswordOwner {
    email?: string | null;
    phone?: string | null;
    firstName?: string | null;
    lastName?: string | null;
}

/** The pieces of a person's details a password may not contain (at least 4 characters each). */
const personalParts = (owner: PasswordOwner = {}): string[] => {
    const parts: string[] = [];
    const local = String(owner.email || "").split("@")[0].toLowerCase();
    if (local) parts.push(...local.split(/[^a-z0-9]+/), local.replace(/[^a-z0-9]/g, ""));
    const digits = String(owner.phone || "").replace(/\D/g, "");
    if (digits.length >= 6) parts.push(digits.slice(-10), digits.slice(-6));
    for (const name of [owner.firstName, owner.lastName]) {
        const n = String(name || "").toLowerCase().replace(/[^a-z]/g, "");
        if (n) parts.push(n);
    }
    return [...new Set(parts.filter((x) => x.length >= 4))];
};

/** Why a password cannot be used, or null when it can. */
export const passwordProblem = (password: unknown, owner: PasswordOwner = {}): string | null => {
    if (typeof password !== "string" || password.length === 0) return "Enter a password.";
    if (password.length < PASSWORD_MIN_LENGTH) return `The password must be at least ${PASSWORD_MIN_LENGTH} characters.`;
    if (password.length > PASSWORD_MAX_LENGTH) return `The password can be at most ${PASSWORD_MAX_LENGTH} characters.`;
    if (password.trim() !== password) return "The password cannot start or end with a space.";
    if (COMMON.has(password.toLowerCase())) return "This password is too common. Choose another.";
    if (!/[A-Z]/.test(password)) return "The password needs an upper-case letter.";
    if (!/[a-z]/.test(password)) return "The password needs a lower-case letter.";
    if (!/[0-9]/.test(password)) return "The password needs a number.";
    if (!/[^A-Za-z0-9]/.test(password)) return "The password needs a symbol, such as @ # $ or !.";
    if (hasRun(password)) return "The password cannot contain a run such as 1234, abcd or 1111.";
    const lower = password.toLowerCase();
    if (personalParts(owner).some((part) => lower.includes(part))) {
        return "The password cannot contain your name, email or mobile number.";
    }
    return null;
};

/** Throws PasswordPolicyError (a 400 for the user) when the password breaks the rule. */
export const assertStrongPassword = (password: unknown, owner: PasswordOwner = {}): void => {
    const problem = passwordProblem(password, owner);
    if (problem) throw new PasswordPolicyError(problem);
};

/** The owner details of a user record, whichever spelling it uses. */
export const ownerOf = (user: any): PasswordOwner => ({
    email: user?.Email ?? user?.email ?? null,
    phone: user?.PhoneNumber ?? user?.phoneNumber ?? user?.phone ?? null,
    firstName: user?.FirstName ?? user?.firstName ?? null,
    lastName: user?.LastName ?? user?.lastName ?? null,
});

import type { Request, Response, NextFunction, RequestHandler } from "express";

/**
 * Input validation (WASA): text that could carry HTML or script is refused before it is saved.
 *
 * - Every text field, on the web and mobile APIs: no `<` or `>`. The one exception is a comparison
 *   before a number, as in lab values ("<5", ">= 60", "< 0.5"): no HTML tag can start that way.
 * - Name, code and contact fields (people, hospitals, organizations, roles, menus; phone, email,
 *   city, state, pincode...): no `<`, `>`, `(` or `)` at all.
 * - Passwords are not checked, and neither are ABDM gateway callbacks or signed webhooks, which
 *   carry other systems' data (FHIR narratives are HTML).
 *
 * The web form guard (clinicx-frontend src/lib/security/safe-text.ts) applies the same rules.
 */

/** A `<` or `>` that is not a comparison before a number. */
const FREE_TEXT_BLOCKED = /[<>](?!=?\s*[-+]?\.?\d)/;
/** Characters a name, code or contact field may not contain. */
const STRICT_BLOCKED = /[<>()]/;

/** Keys (lower case, no underscores) whose values are names, codes or contact details. */
const STRICT_KEYS = new Set([
    // people
    "firstname", "lastname", "middlename", "fullname", "patientname", "doctorname", "username",
    "displayname", "guardianname", "fathername", "mothername", "spousename", "emergencycontactname",
    "contactperson", "contactpersonname", "contactname", "beneficiaryname",
    // hospitals, organizations, roles, menus
    "hospitalname", "organizationname", "orgname", "hospitalcode", "orgcode", "organizationcode",
    "employeeid", "employeecode", "registrationnumber", "licensenumber", "rolename", "menuname",
    // contact
    "phone", "phonenumber", "mobile", "mobilenumber", "alternatephone", "alternatemobile",
    "alternatemobilenumber", "contactnumber", "helplinenumber", "emergencycontactphone",
    "emergencycontactnumber", "whatsappnumber", "landline", "countrycode", "contact", "identity",
    "email", "emailaddress", "contactemail",
    // place
    "city", "state", "district", "country", "pincode", "postalcode", "zipcode",
]);

/** Routes where a plain `name` key is the name of a hospital, organization, role, menu or user. */
const NAME_IS_STRICT_ON = /^\/(v1\/)?api\/(organizations\/(createorg|updateorg)|hospitals\/(createhospital|updatehospital)|default-organizations|sidebar\/menus|users|roles)(\/|$)/i;

/** Routes whose bodies come from other systems, not from a user's form. */
const NOT_CHECKED = [
    /^\/api\/v3\//i, // ABDM gateway callbacks (HIP / HIU), FHIR bundles
    /^\/api\/abdm\//i, // ABDM flows (encrypted or gateway data)
    /^\/api\/payments\/webhook/i, // Razorpay, signed
    /^\/api\/webhooks\//i, // MedSense report results
];

const SKIP_KEY = /password/i;

const normalizeKey = (key: string) => key.replace(/[_\s-]/g, "").toLowerCase();

/** "HospitalCode" / "first_name" / "medications[2].instructions" -> "Hospital code" / "First name" / "Instructions" */
export const fieldLabel = (path: string): string => {
    const last = path.split(".").pop()?.replace(/\[\d+\]$/, "") || path;
    const words = last
        .replace(/[_-]+/g, " ")
        .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
        .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
        .trim()
        .toLowerCase();
    return words ? words.charAt(0).toUpperCase() + words.slice(1) : "This field";
};

export interface BlockedText {
    /** Where the value sits in the body, e.g. "user.FirstName" */
    path: string;
    strict: boolean;
}

/** True when `key` names a name, code or contact field for a request to `path`. */
export const isStrictKey = (key: string, requestPath: string): boolean => {
    const k = normalizeKey(key);
    if (STRICT_KEYS.has(k)) return true;
    return k === "name" && NAME_IS_STRICT_ON.test(requestPath);
};

/** The first value in `value` that breaks the rules, or null. */
export const findBlockedText = (value: unknown, requestPath: string, path = "", key = "", depth = 0): BlockedText | null => {
    if (depth > 20 || value === null || value === undefined) return null;
    if (typeof value === "string") {
        if (key && SKIP_KEY.test(key)) return null;
        const strict = !!key && isStrictKey(key, requestPath);
        if (strict ? STRICT_BLOCKED.test(value) : FREE_TEXT_BLOCKED.test(value)) return { path: path || key, strict };
        return null;
    }
    if (Array.isArray(value)) {
        for (let i = 0; i < value.length; i++) {
            const hit = findBlockedText(value[i], requestPath, `${path}[${i}]`, key, depth + 1);
            if (hit) return hit;
        }
        return null;
    }
    if (typeof value === "object") {
        for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
            if (SKIP_KEY.test(k)) continue;
            const hit = findBlockedText(v, requestPath, path ? `${path}.${k}` : k, k, depth + 1);
            if (hit) return hit;
        }
    }
    return null;
};

export const blockedTextMessage = (hit: BlockedText): string =>
    hit.strict
        ? `${fieldLabel(hit.path)} can't contain < > ( ).`
        : `${fieldLabel(hit.path)} can't contain < or > (only before a number, like <5).`;

/** The first rule broken by the request's body or query string, or null. */
export const checkRequestText = (req: Request): BlockedText | null => {
    const requestPath = (req.originalUrl || req.url || "").split("?")[0];
    if (NOT_CHECKED.some((re) => re.test(requestPath))) return null;
    // Query strings are only searches and filters, so only the free-text rule applies there.
    for (const [k, v] of Object.entries(req.query || {})) {
        const values = Array.isArray(v) ? v : [v];
        for (const item of values) {
            if (typeof item === "string" && !SKIP_KEY.test(k) && FREE_TEXT_BLOCKED.test(item)) return { path: k, strict: false };
        }
    }
    return findBlockedText(req.body, requestPath);
};

const refuse = (res: Response, hit: BlockedText) =>
    res.status(400).json({ success: false, message: blockedTextMessage(hit), field: hit.path });

/** Global check, after the JSON and form parsers. */
export const inputSafetyMiddleware = (req: Request, res: Response, next: NextFunction) => {
    const hit = checkRequestText(req);
    if (hit) return refuse(res, hit);
    next();
};

/**
 * Multipart bodies are parsed by multer inside each route, after the global check has run, so the
 * upload middlewares run the same check once multer has filled req.body.
 */
export const withTextCheck = (handler: RequestHandler): RequestHandler => (req, res, next) =>
    handler(req, res, (err?: unknown) => {
        if (err) return next(err);
        const hit = checkRequestText(req);
        if (hit) return refuse(res, hit);
        next();
    });

/** Wraps a multer instance so that every upload middleware it makes also checks the text fields. */
export const checkedMulter = <T extends { single: Function; array: Function; fields: Function; any: Function; none: Function }>(instance: T): T => {
    const wrap = (name: "single" | "array" | "fields" | "any" | "none") =>
        (...args: unknown[]) => withTextCheck((instance[name] as (...a: unknown[]) => RequestHandler).apply(instance, args));
    return { ...instance, single: wrap("single"), array: wrap("array"), fields: wrap("fields"), any: wrap("any"), none: wrap("none") } as T;
};

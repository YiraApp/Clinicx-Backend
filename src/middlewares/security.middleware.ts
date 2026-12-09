import type { NextFunction, Request, Response } from "express";

/**
 * Web security for every response: the standard protective headers and a limit on login, OTP and
 * password-reset attempts. No new dependency: each part is small.
 *
 * Which websites may call the API from a browser (CORS) is set in Azure (App Service > API > CORS),
 * which answers before this app does, so the app keeps plain cors() and holds no origin list.
 */

const isHttps = (req: Request): boolean =>
    req.secure || String(req.headers["x-forwarded-proto"] ?? "").split(",")[0]?.trim() === "https";

/**
 * Standard protective headers. The API's own responses may not be shown inside any page
 * (X-Frame-Options DENY, frame-ancestors 'none'). Files under /public get no framing rule, as
 * before: the web apps preview documents from there inside their own pages.
 */
export const securityHeaders = (req: Request, res: Response, next: NextFunction): void => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
    if (isHttps(req)) res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
    if (!req.path.startsWith("/public/")) {
        res.setHeader("X-Frame-Options", "DENY");
        res.setHeader("Content-Security-Policy", "frame-ancestors 'none'");
    }
    next();
};

/**
 * The last stop for errors passed to next(): a body that is not JSON, one over the size limit, or
 * a route that threw. Answers a short JSON message, never Express's default HTML page, which
 * shows the stack trace and server file paths. Server errors are logged by message only.
 */
export const errorHandler = (err: any, req: Request, res: Response, next: NextFunction): void => {
    if (res.headersSent) return next(err);
    const raw = Number(err?.status ?? err?.statusCode);
    const status = raw >= 400 && raw < 600 ? raw : 500;
    if (status >= 500) console.error(`[Error] ${req.method} ${req.path}:`, err?.message || err);
    const message =
        err?.type === "entity.parse.failed" ? "The request body is not valid JSON."
        : err?.type === "entity.too.large" ? "The request body is too large."
        : status === 429 ? "Too many requests."
        : status < 500 ? "The request could not be processed."
        : "Something went wrong. Please try again.";
    res.status(status).json({ success: false, status: false, message });
};

// ---- attempt limits ----

export interface AttemptRule {
    name: string;
    /** Lower-case request paths (POST), exact. */
    paths: string[];
    windowMs: number;
    /** Attempts per client IP in the window. */
    perIp: number;
    /** Attempts per account (phone, email or username from the body) in the window. */
    perAccount?: number;
}

const MINUTES = 60_000;

/** Login, OTP and password-reset endpoints of the web and mobile APIs. */
export const ATTEMPT_RULES: AttemptRule[] = [
    { name: "login", paths: ["/api/auth/login", "/v1/api/auth/login"], windowMs: 15 * MINUTES, perIp: 50, perAccount: 10 },
    {
        name: "otp-send",
        paths: ["/api/users/sendotp", "/v1/api/auth/sendotp", "/v1/api/auth/resend-otp", "/v1/api/auth/signup-otp", "/api/auth/forgot-password", "/v1/api/auth/forgot_password", "/api/public/patient-lookup/send-otp"],
        windowMs: 15 * MINUTES, perIp: 60, perAccount: 5,
    },
    {
        name: "otp-verify",
        paths: ["/api/users/verifyotp", "/v1/api/auth/verify_otp", "/v1/api/auth/verify-login", "/api/auth/validate-reset-token", "/api/auth/reset-password", "/v1/api/auth/reset_password", "/v1/api/auth/change_password", "/api/public/patient-lookup/verify"],
        windowMs: 15 * MINUTES, perIp: 60, perAccount: 10,
    },
    { name: "register", paths: ["/api/auth/register", "/v1/api/auth/register"], windowMs: 15 * MINUTES, perIp: 30 },
    // The registration and booking pages check an email on leaving the field and on submit.
    { name: "email-check", paths: ["/api/users/check-email"], windowMs: 15 * MINUTES, perIp: 30 },
];

/** An address without its port: "1.2.3.4:5678" and "[2001:db8::1]:443" lose the port; bare IPv6 is kept whole. */
const withoutPort = (raw: string): string => {
    const bracketed = /^\[([^\]]+)\](?::\d+)?$/.exec(raw);
    if (bracketed) return bracketed[1]!;
    return /^\d+\.\d+\.\d+\.\d+:\d+$/.test(raw) ? raw.slice(0, raw.lastIndexOf(":")) : raw;
};

/**
 * The client's IP: the LAST X-Forwarded-For entry, the one Azure's front end appends ("ip:port"),
 * without its port. Earlier entries come from the client itself and can be anything, so they are
 * never used: a client rotating its own header must not get a fresh per-IP count. Without the
 * header, the socket's address.
 */
export const clientIp = (req: Request): string => {
    const entries = String(req.headers["x-forwarded-for"] ?? "").split(",").map((s) => s.trim()).filter(Boolean);
    const raw = entries.length > 0 ? entries[entries.length - 1]! : (req.ip || req.socket?.remoteAddress || "unknown");
    return withoutPort(raw);
};

/** The account a login or OTP call is about, from the fields the web and mobile apps send. */
export const accountOf = (body: any): string | null => {
    if (!body || typeof body !== "object") return null;
    for (const key of ["identity", "phoneNumber", "phone", "mobile", "mobileNumber", "email", "username", "userName", "contact"]) {
        const value = body[key];
        if (typeof value === "string" && value.trim()) return value.trim().toLowerCase().replace(/[\s-]/g, "");
    }
    return null;
};

/**
 * Counts attempts per rule, per IP and per account, in fixed windows held in memory (one app
 * instance). Past a limit the request is answered 429 with Retry-After, before any handler runs.
 */
export const createAttemptLimiter = (rules: AttemptRule[] = ATTEMPT_RULES, clock: () => number = Date.now) => {
    const counts = new Map<string, { count: number; resetAt: number }>();
    let lastSweep = clock();
    const hit = (key: string, windowMs: number, limit: number, now: number): number | null => {
        const entry = counts.get(key);
        if (!entry || entry.resetAt <= now) {
            counts.set(key, { count: 1, resetAt: now + windowMs });
            return null;
        }
        entry.count += 1;
        return entry.count > limit ? entry.resetAt : null;
    };
    const limiter = (req: Request, res: Response, next: NextFunction): void => {
        if (req.method !== "POST") return next();
        const path = req.path.toLowerCase().replace(/\/+$/, "");
        const rule = rules.find((r) => r.paths.includes(path));
        if (!rule) return next();
        const now = clock();
        if (now - lastSweep > 5 * MINUTES) {
            for (const [key, entry] of counts) if (entry.resetAt <= now) counts.delete(key);
            lastSweep = now;
        }
        const blockedUntil = [
            hit(`${rule.name}|ip|${clientIp(req)}`, rule.windowMs, rule.perIp, now),
            ...(rule.perAccount && accountOf(req.body) ? [hit(`${rule.name}|account|${accountOf(req.body)}`, rule.windowMs, rule.perAccount, now)] : []),
        ].filter((t): t is number => t !== null);
        if (blockedUntil.length === 0) return next();
        const seconds = Math.max(1, Math.ceil((Math.max(...blockedUntil) - now) / 1000));
        const minutes = Math.ceil(seconds / 60);
        res.setHeader("Retry-After", String(seconds));
        res.status(429).json({
            success: false,
            status: false,
            message: `Too many attempts. Please try again in ${minutes} minute${minutes === 1 ? "" : "s"}.`,
        });
    };
    return Object.assign(limiter, { reset: () => counts.clear() });
};

export const attemptLimiter = createAttemptLimiter();

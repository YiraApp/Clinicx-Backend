import type { Request, Response, NextFunction } from "express";
import { AppDataSource } from "../config/database.js";
import { APILog } from "../models/Logs/apilog.model.js";
import { headersForLog, isLookupPath, maskHeadersForLog, maskRequestBodyForLog, maskResponseForLog } from "../utils/log-mask.utils.js";
import { resolveRequestIdentity } from "./request-identity.js";

/** Profile share links carry their secret in the path; never store or print it. */
const redactShareSecrets = (path: string) => path.replace(/(\/shared-profile\/)[^/?#]+/gi, "$1********");

/** The URL for the console: a lookup by mobile or email loses its query and any long number in its path (WASA finding 4). */
const logUrl = (req: Request): string => isLookupPath(req.path) ? req.path.replace(/\d{6,}/g, "********") : redactShareSecrets(req.originalUrl || req.url || req.path);

/** Responses that carry a share link URL, a shared profile's records, a patient's past-records bundle, or their bills and policies. */
const isShareRequest = (path: string) => /\/shared-profile\/|\/patient\/share-links|\/past-records|\/patient\/(billing|policies)/i.test(path || "");

const apiLogRepository = AppDataSource.getRepository(APILog);

// Public for reads only: the mobile app and the public pages read diet foods and templates; changing
// them needs a signed-in user.
const READ_ONLY_PUBLIC_PREFIXES = ["/api/diet/foods", "/api/diet/templates", "/v1/api/diet/foods", "/v1/api/diet/templates"];

/** Requests under a public prefix that the public pages never make. */
function isStaffOnlyRequest(method: string, path: string): boolean {
    const isRead = method === "GET" || method === "HEAD" || method === "OPTIONS";
    if (path.endsWith("/settings/history")) return true;
    if (path.startsWith("/api/feedback")) return !isRead && !(method === "POST" && path.replace(/\/$/, "") === "/api/feedback");
    return !isRead && READ_ONLY_PUBLIC_PREFIXES.some(prefix => path === prefix || path.startsWith(`${prefix}/`));
}

/**
 * Global combined middleware for structured request logging and JWT authentication.
 * Inspired by the C# LoggingMiddleware.
 */
export const loggingMiddleware = async (req: Request, res: Response, next: NextFunction) => {
    const startTime = Date.now();
    // The full path, read now: inside a mounted router req.path is relative (/abdm/..., not /api/abdm/...),
    // and the response is logged from there.
    const fullPath = req.path;
    const requestedOn = new Date();

    // Whitelist for public endpoints that skip JWT validation.
    // WASA (8 Dec 2026, finding 1): /api/hospitals, /api/providers, /api/roles, /api/default-organization(s),
    // /api/payments/hospital-configuration and /api/patients/quick-check were listed here and answered
    // anyone with whole records. They need a login now; the signed-out pages read /api/public instead,
    // which returns display fields only.
    const publicRoutes = [
        "/api/public/",
        "/api/auth/login",
        "/api/auth/refresh",
        "/api/auth/register",
        "/api/auth/forgot-password",
        "/api/auth/reset-password",
        "/api/auth/validate-reset-token",
        "/api/payments/create-order",
        "/api/payments/verify",
        "/api/appointments/book",
        "/api/appointments/book-from-pulse",
        "/api/users/sendOTP",
        "/api/users/verifyOTP",
        "/health",
        "/api/consent/request",
        "/api/consent/data",
        "/api/consent/submit",
        "/api/redirections",
        "/favicon.ico",
        "/robots.txt",
        "/api/clinical-summary/share",
        "/api/patients/registration-link",
        "/api/patients/register",
        "/api/patients/next-token",
        // POST only. Signed out, checkEmailGuard (user-save-guard.ts) drops the phone and profile hints unless the
        // visitor proved the mobile with an OTP, so the answer is only available or already registered.
        "/api/users/check-email",
        // The self-registration pages save new patients signed out; user-save-guard.ts checks the token
        // itself and limits a signed-out call to creating a brand-new patient, or to a mobile number the
        // visitor proved with an OTP (patient lookup token).
        "/api/users/updateUser",
        "/api/v1/mobile/auth/signup-otp",
        "/api/v1/mobile/auth/register",
        "/api/v1/mobile/auth/login",
        "/api/v1/mobile/auth/sendotp",
        "/api/v1/mobile/auth/verify-login",
        "/api/v1/mobile/auth/resend-otp",
        "/api/v1/mobile/auth/refresh",
        "/api/v1/mobile/auth/forgot-password",
        "/api/v1/mobile/auth/reset-password",
        "/api/v1/mobile/auth/forgot_password",
        "/api/v1/mobile/auth/verify_otp",
        "/api/v1/mobile/auth/change_password",
        "/api/v1/mobile/auth/reset_password",
        "/api/v1/mobile/auth/app-version",
        "/mobile/api/v1/auth/signup-otp",
        "/mobile/api/v1/auth/register",
        "/mobile/api/v1/auth/login",
        "/mobile/api/v1/auth/sendotp",
        "/mobile/api/v1/auth/verify-login",
        "/mobile/api/v1/auth/resend-otp",
        "/mobile/api/v1/auth/refresh",
        "/mobile/api/v1/auth/forgot-password",
        "/mobile/api/v1/auth/reset-password",
        "/mobile/api/v1/auth/forgot_password",
        "/mobile/api/v1/auth/verify_otp",
        "/mobile/api/v1/auth/change_password",
        "/mobile/api/v1/auth/reset_password",
        "/mobile/api/v1/auth/app-version",
        "/v1/api/auth/signup-otp",
        "/v1/api/auth/register",
        "/v1/api/auth/login",
        "/v1/api/auth/sendotp",
        "/v1/api/auth/verify-login",
        "/v1/api/auth/resend-otp",
        "/v1/api/auth/refresh",
        "/v1/api/auth/forgot-password",
        "/v1/api/auth/reset-password",
        "/v1/api/auth/validate-reset-token",
        "/v1/api/auth/forgot_password",
        "/v1/api/auth/verify_otp",
        "/v1/api/auth/change_password",
        "/v1/api/auth/reset_password",
        "/v1/api/auth/app-version",
        "/v1/api/auth/offers",
        "/v1/api/auth/shared-profile/",
        "/api/feedback",
        "/api/diet/foods",
        "/api/diet/templates",
        "/v1/api/diet/foods",
        "/v1/api/diet/templates",
        "/v1/api/auth/device-token",
        "/mobile/api/v1/auth/device-token",
        "/api/v1/mobile/auth/device-token",
        "/v1/api/auth/logout",
        "/mobile/api/v1/auth/logout",
        "/api/v1/mobile/auth/logout",
        "/api/auth/logout",
        "/api/webhooks/medsense",
        // ABDM callbacks carry ABDM's token, not ours: abdm-callback.service checks them
        "/api/v3/"
    ];

    const cleanReqPath = (req.path || "").toLowerCase();
    const isPublic = !isStaffOnlyRequest(req.method, cleanReqPath) && (
        publicRoutes.some(route => cleanReqPath.startsWith(route.toLowerCase())) ||
        cleanReqPath.endsWith("/pdf") ||
        (cleanReqPath.includes("/prescriptions/") && cleanReqPath.includes("/pdf")));

    // Capture initial request metadata
    const requestLog = new APILog();
    requestLog.Method = req.method;
    // A lookup by mobile or email keeps neither in the log, from the path or the query (WASA finding 4).
    requestLog.Path = isLookupPath(req.path) ? redactShareSecrets(req.path).replace(/\d{6,}/g, "********") : redactShareSecrets(req.path);
    requestLog.QueryString = JSON.stringify(isLookupPath(req.path)
        ? maskRequestBodyForLog(req.path, { ...req.query })
        : req.query?.token ? { ...req.query, token: "********" } : req.query);
    requestLog.RequestedOn = requestedOn;

    // Capture Network & Device Info
    let clientIp: string = "";
    const xForwardedFor = req.headers["x-forwarded-for"];
    if (Array.isArray(xForwardedFor)) {
        clientIp = xForwardedFor[0] || "";
    } else if (typeof xForwardedFor === "string") {
        clientIp = xForwardedFor;
    } else {
        clientIp = (req.headers["x-real-ip"] as string) || req.ip || req.socket?.remoteAddress || "";
    }
    const ip = (clientIp as any).split(",")[0].trim();

    requestLog.IPAddress = ip;
    requestLog.DeviceInfo = (req.headers["user-agent"] || "").substring(0, 500);

    // Truncate and mask RequestBody
    if (req.body) {
        const bodyStr = JSON.stringify(maskRequestBodyForLog(fullPath, req.body));
        requestLog.RequestBody = bodyStr.length > 2000 ? bodyStr.substring(0, 2000) + "... [truncated]" : bodyStr;
    }


    const timeStr = new Date().toLocaleTimeString();
    console.log(`📥 [${timeStr}] ${req.method} ${logUrl(req)} (from ${ip || 'unknown'})`);
    if (process.env.NODE_ENV !== 'production' && requestLog.RequestBody && requestLog.RequestBody !== '{}') {
        console.log(`   Body: ${requestLog.RequestBody}`);
    }

    // Every header but Authorization (the caller's JWT), and ABDM's own token headers masked
    requestLog.RequestHeaders = JSON.stringify(maskHeadersForLog(req.path, headersForLog(req.headers))).substring(0, 2000);

    // Capture Audit Tracking (Action, EntityId, EntityType)
    const pathParts = req.path.split("/").filter((p: string) => p && p !== "api");
    if (pathParts.length > 0) {
        requestLog.EntityType = pathParts[0] || null;
        if (pathParts.length > 1) {
            const secondPart = pathParts[1];
            if (secondPart && (/^[0-9a-fA-F-]{36}$/.test(secondPart) || /^\d+$/.test(secondPart))) {
                requestLog.EntityId = secondPart;
            }
        }

        if (req.method === "POST") {
            requestLog.Action = req.path.includes("login") ? "LOGIN" : "CREATE";
        } else if (req.method === "PUT" || req.method === "PATCH") {
            requestLog.Action = "UPDATE";
        } else if (req.method === "DELETE") {
            requestLog.Action = "DELETE";
        } else {
            requestLog.Action = "READ";
        }
    }

    let isSaved = false;
    const saveLog = async () => {
        if (isSaved) return;
        isSaved = true;

        // Populate User Context from Request (set by authMiddleware or later in this middleware)
        const userId = (req as any).userId || (req as any).user?.userId;
        if (userId) requestLog.UserId = userId;

        // Capture Role & Org Context from Headers
        const roleId = req.headers["x-role-id"] as string | undefined;
        const roleName = req.headers["x-role-name"] as string | undefined;
        const orgId = req.headers["x-org-id"] as string | undefined;
        const hospitalId = req.headers["x-hospital-id"] as string | undefined;

        if (roleId) requestLog.RoleId = roleId;
        if (roleName) requestLog.RoleName = roleName;

        // Role-based Org/Hospital logic
        const parsedOrgId = orgId ? parseInt(orgId) : null;
        const parsedHospitalId = hospitalId ? parseInt(hospitalId) : null;

        if (roleName === "Yira System Admin") {
            requestLog.OrgId = null;
            requestLog.HospitalId = null;
        } else if (roleName === "Org Admin") {
            requestLog.OrgId = isNaN(Number(parsedOrgId)) ? null : (parsedOrgId as any);
            requestLog.HospitalId = null;
        } else if (roleName) {
            // Hospital Admin / Provider / Front Desk / Patient
            requestLog.OrgId = isNaN(Number(parsedOrgId)) ? null : (parsedOrgId as any);
            requestLog.HospitalId = isNaN(Number(parsedHospitalId)) ? null : (parsedHospitalId as any);
        }

        // Async Location Lookup (if IP is valid and not local)
        const isLocal = ip === "::1" || ip === "127.0.0.1" || ip.startsWith("192.168.") || ip.startsWith("10.");

        if (isLocal) {
            requestLog.Location = "Local";
        } else if (ip && !requestLog.Location) {
            try {
                // Using ipapi.co (supports HTTPS and more detailed data)
                const locResponse = await fetch(`https://ipapi.co/${ip}/json/`);
                if (locResponse.ok) {
                    const locData = await locResponse.json() as any;
                    if (!locData.error) {
                        requestLog.Location = `${locData.city}, ${locData.region}, ${locData.country_name}`;
                    }
                }
            } catch (err) {
                // Silently fail location lookup
            }
        }

        // Save log asynchronously
        apiLogRepository.save(requestLog).catch(err => {
            console.error("Error saving API log:", err);
        });
    };

    try {
        // Step 1: Intercept response to capture body and status
        const originalSend = res.send;
        res.send = function (body: any) {
            const durationMs = Date.now() - startTime;

            let responseStr = "";
            if (typeof body === "string") {
                responseStr = body;
            } else {
                try {
                    responseStr = JSON.stringify(body);
                } catch (e) {
                    responseStr = "[Unserializable Response]";
                }
            }

            responseStr = maskResponseForLog(fullPath, responseStr);
            requestLog.Response = isShareRequest(req.path)
                ? "[not logged: contains a share link or shared health records]"
                : responseStr.length > 2000 ? responseStr.substring(0, 2000) + "... [truncated]" : responseStr;
            requestLog.ResponseStatusCode = res.statusCode;
            requestLog.ResponseTimeMs = durationMs;
            requestLog.UpdatedOn = new Date();

            console.log(`📤 [${new Date().toLocaleTimeString()}] ${res.statusCode} ${req.method} ${logUrl(req)} (${durationMs}ms)`);

            // Fire and forget
            saveLog();
            return originalSend.apply(res, arguments as any);
        };

        // Step 2: JWT Authentication for protected routes

        if (!isPublic) {
            const identity = await resolveRequestIdentity(req);
            if (identity.failure !== undefined) {
                res.status(401).json({ error: identity.failure });
                return;
            }

            // Attach user ID to the request object
            (req as any).userId = identity.user.userId;
            (req as any).user = identity.user; // For compatibility
        }

        next();
    } catch (error: any) {
        // Step 4: Handle middleware errors
        const durationMs = Date.now() - startTime;
        console.error("Critical error in loggingMiddleware:", error);

        if (!res.headersSent) {
            res.status(500).json({ error: "Internal Server Error", detail: error.message });
        }

        requestLog.Response = JSON.stringify({ error: "Internal Server Error", detail: error.message });
        requestLog.ResponseStatusCode = 500;
        requestLog.ResponseTimeMs = durationMs;
        requestLog.UpdatedOn = new Date();
        saveLog();
    }
};

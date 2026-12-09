import type { Request, Response, NextFunction } from "express";
import { verifyAccessToken, type TokenPayload } from "../utils/jwt.utils.js";
import { mobile10, verifyLookupToken } from "../services/Public/public-data.js";

/**
 * Who may call POST /api/users/updateUser, and for what.
 *
 * The same endpoint creates and edits staff accounts (the admins' user pages) and registers patients
 * (front-desk registration, the self-registration link and the public registration page). WASA found
 * it open: anyone could rename any account, change its phone or email, or give it any role. Now:
 *
 * - Yira System Admin, Org Admin, Hospital Admin: anything, as before.
 * - Other clinic staff (Front Desk and the like): patients only. Every role in the request must be
 *   Patient, and the account it would change must not hold a staff role.
 * - A signed-in patient: themselves and their own family members only, Patient role only.
 * - Signed out: a brand-new patient only. No existing account (by id, phone or email) is changed and no
 *   one is added under another account.
 * - Signed out with a patient lookup token (the visitor proved the mobile number with an OTP, from
 *   /api/public/patient-lookup/verify): also the profiles on that number, and new family members under
 *   them. Nothing on another number.
 *
 * For everyone but the admins the password, status and role-removal fields are dropped, and the target's
 * sessions are kept.
 */

export const USER_ADMIN_ROLES = ["Yira System Admin", "Org Admin", "Hospital Admin"];
const PATIENT_ROLE = "patient";
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface UserSaveChecks {
    verify(token: string): TokenPayload | null;
    isActiveToken(token: string): Promise<boolean>;
    /** The names of the user's active roles. */
    roleNamesOf(userId: string): Promise<string[]>;
    /** The role name for a role id, or null when there is none. */
    roleNameOfId(roleId: string): Promise<string | null>;
    findUser(id: string): Promise<{ Id: string; ParentUserId?: string | null; PhoneNumber?: string | null } | null>;
    findPrimaryByPhone(phone: string): Promise<{ Id: string; PhoneNumber?: string | null } | null>;
    findPrimaryByEmail(email: string): Promise<{ Id: string; PhoneNumber?: string | null } | null>;
    /** The mobile number a patient lookup token proves for this request's PhoneNumber, or null. */
    verifyLookup?(token: unknown, phone: unknown): string | null;
}

const databaseChecks: UserSaveChecks = {
    verify: verifyAccessToken,

    async isActiveToken(token: string) {
        const { tokenRepository } = await import("../repositories/Account/token.repository.js");
        const record = await tokenRepository.findByAccessToken(token, verifyAccessToken(token)?.userId);
        return !!record && !record.IsRevoked;
    },

    async roleNamesOf(userId: string) {
        const { AppDataSource } = await import("../config/database.js");
        const rows = await AppDataSource.query(
            `SELECT DISTINCT r.RoleName
             FROM UserRoles ur
             INNER JOIN Roles r ON r.Id = ur.RoleId
             WHERE ur.UserId = @0 AND ur.IsDeleted = 0 AND ur.Status = 1`,
            [userId]
        );
        return Array.isArray(rows) ? rows.map((row: any) => String(row.RoleName ?? "")) : [];
    },

    async roleNameOfId(roleId: string) {
        const { AppDataSource } = await import("../config/database.js");
        const rows = await AppDataSource.query(`SELECT TOP 1 RoleName FROM Roles WHERE Id = @0`, [roleId]);
        return Array.isArray(rows) && rows.length ? String(rows[0].RoleName ?? "") : null;
    },

    async findUser(id: string) {
        const { userRepository } = await import("../repositories/Account/user.repository.js");
        return await userRepository.findById(id);
    },

    async findPrimaryByPhone(phone: string) {
        const { userRepository } = await import("../repositories/Account/user.repository.js");
        return await userRepository.findPrimaryByPhone(phone);
    },

    async findPrimaryByEmail(email: string) {
        const { userRepository } = await import("../repositories/Account/user.repository.js");
        return await userRepository.findPrimaryByEmail(email);
    },

    verifyLookup: verifyLookupToken,
};

const sameId = (a: unknown, b: unknown) => !!a && !!b && String(a).toLowerCase() === String(b).toLowerCase();

/** userService.updateUser's own rule for "create a family member under another account". */
export const isSecondaryRelation = (body: any): boolean =>
    Boolean(body?.ParentUserId) ||
    (Boolean(body?.Relation) && !["Admin", "Self", "Primary"].includes(body.Relation)) ||
    body?.IsPrimary === false;

/** Every role the request would give is Patient (role ids or role names). */
const onlyPatientRoles = async (body: any, checks: UserSaveChecks): Promise<boolean> => {
    const refs: string[] = [];
    if (body?.RoleId) refs.push(String(body.RoleId));
    if (body?.workspaces !== undefined && !Array.isArray(body.workspaces)) return false;
    for (const workspace of body?.workspaces ?? []) {
        const ref = workspace?.roleId ?? workspace?.RoleId;
        if (!ref) return false;
        refs.push(String(ref));
    }
    for (const ref of refs) {
        const name = GUID.test(ref) ? await checks.roleNameOfId(ref) : ref;
        if ((name ?? "").trim().toLowerCase() !== PATIENT_ROLE) return false;
    }
    return true;
};

/** The existing account updateUser would change, as userService.updateUser finds it; null when it creates one. */
const existingTarget = async (body: any, checks: UserSaveChecks): Promise<{ Id: string; ParentUserId?: string | null; PhoneNumber?: string | null } | null> => {
    if (body?.Id) return await checks.findUser(String(body.Id));
    if (isSecondaryRelation(body)) return null;
    if (body?.PhoneNumber) {
        const byPhone = await checks.findPrimaryByPhone(String(body.PhoneNumber));
        if (byPhone) return byPhone;
    }
    const email = typeof body?.Email === "string" ? body.Email.trim() : "";
    if (email) return await checks.findPrimaryByEmail(email);
    return null;
};

const isStaff = (roles: string[]) => roles.some((role) => role.trim().toLowerCase() !== PATIENT_ROLE);

/** Fields only the admins may send. */
const dropAdminFields = (body: any) => {
    delete body.Password;
    delete body.Status;
    body.preserveExistingRoles = true;
    body.revokeTokens = false;
};

const refuse = (res: Response, status: number, error: string) => {
    res.status(status).json({ error, message: error });
};

export const createUserSaveGuard = (checks: UserSaveChecks = databaseChecks) =>
    async (req: Request, res: Response, next: NextFunction) => {
        try {
            const body: any = req.body ?? {};
            const lookupToken = body.lookupToken;
            delete body.lookupToken;
            const authHeader = req.headers.authorization;
            const token = authHeader?.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";

            let callerId: string | null = null;
            if (token) {
                const payload = checks.verify(token);
                // A stale token gets 401 so the app refreshes it and tries again, never "signed out".
                if (!payload?.userId) return refuse(res, 401, "Access token is invalid or expired");
                if (!(await checks.isActiveToken(token))) return refuse(res, 401, "Token has been revoked");
                callerId = String(payload.userId);
                (req as any).userId = callerId;
                (req as any).user = payload;
            }

            const callerRoles = callerId ? await checks.roleNamesOf(callerId) : [];
            const adminRoles = USER_ADMIN_ROLES.map((role) => role.toLowerCase());
            if (callerRoles.some((role) => adminRoles.includes(role.trim().toLowerCase()))) return next();

            if (!(await onlyPatientRoles(body, checks))) {
                return refuse(res, 403, "Only Yira System Admin, Org Admin or Hospital Admin can give roles other than Patient.");
            }
            const target = await existingTarget(body, checks);
            if (body?.Id && !target) return refuse(res, 404, "User with provided ID not found.");

            if (callerId && isStaff(callerRoles)) {
                // Clinic staff registering or updating a patient.
                if (target && isStaff(await checks.roleNamesOf(target.Id))) {
                    return refuse(res, 403, "This account belongs to clinic staff. Only an admin can change it; use a different mobile number for the patient.");
                }
            } else if (callerId) {
                // A signed-in patient: themselves and their own family.
                if (body?.ParentUserId && !sameId(body.ParentUserId, callerId)) {
                    return refuse(res, 403, "You can add family members to your own account only.");
                }
                if (target && !sameId(target.Id, callerId) && !sameId(target.ParentUserId, callerId)) {
                    return refuse(res, 403, "You can change your own details and your family members' only.");
                }
            } else {
                const verifiedMobile = checks.verifyLookup ? checks.verifyLookup(lookupToken, body?.PhoneNumber) : null;
                if (verifiedMobile) {
                    // Signed out, but the visitor proved this mobile number with an OTP: the profiles on
                    // that number and new family members under them, nothing on another number.
                    const onVerifiedMobile = (user: { PhoneNumber?: string | null } | null) =>
                        !!user && mobile10(user.PhoneNumber) === verifiedMobile;
                    const notOnMobile = "You can change only the profiles on the mobile number you verified.";
                    if (target && !onVerifiedMobile(target)) return refuse(res, 403, notOnMobile);
                    if (body?.ParentUserId && !onVerifiedMobile(await checks.findUser(String(body.ParentUserId)))) {
                        return refuse(res, 403, notOnMobile);
                    }
                } else {
                    // Signed out: a brand-new patient only.
                    if (body?.Id || isSecondaryRelation(body)) {
                        return refuse(res, 401, "Sign in to change an account or add a family member.");
                    }
                    if (target) {
                        return refuse(res, 409, "This mobile number or email is already registered. Sign in, or ask the clinic's front desk to register you.");
                    }
                }
            }

            dropAdminFields(body);
            next();
        } catch (error: any) {
            console.error("[Users] updateUser access check failed:", error?.message);
            refuse(res, 500, "Your access could not be checked.");
        }
    };

export const userSaveGuard = createUserSaveGuard();

/**
 * What POST /api/users/check-email may be told about other accounts (WASA 8 Dec 2026, finding 4 and its re-test).
 *
 * The signed-out registration and booking pages ask whether an email is free before they save. The check also takes
 * hints (phone, userId, parentUserId) so a family can share an email; from a signed-out visitor those hints let anyone
 * confirm which email goes with which mobile number or account. Now:
 *
 * - Signed in (a valid, active access token): as before.
 * - Signed out with a patient lookup token for the phone in the body (the visitor proved that mobile with an OTP): the
 *   hints count, and a userId or parentUserId only when that profile is on the verified mobile.
 * - Signed out without one: the hints are dropped, so the answer is only "available" or "already registered". The save
 *   itself refuses such a visitor any registered mobile or email (409 above), so nothing they can save is lost.
 */
export const createCheckEmailGuard = (checks: UserSaveChecks = databaseChecks) =>
    async (req: Request, res: Response, next: NextFunction) => {
        try {
            const body: any = req.body && typeof req.body === "object" ? req.body : {};
            req.body = body;
            const lookupToken = body.lookupToken;
            delete body.lookupToken;
            const authHeader = req.headers.authorization;
            const token = authHeader?.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";

            if (token) {
                const payload = checks.verify(token);
                // A stale token gets 401 so the app refreshes it and tries again, the same as the save.
                if (!payload?.userId) return refuse(res, 401, "Access token is invalid or expired");
                if (!(await checks.isActiveToken(token))) return refuse(res, 401, "Token has been revoked");
                return next();
            }

            const verifiedMobile = checks.verifyLookup ? checks.verifyLookup(lookupToken, body.phone) : null;
            if (!verifiedMobile) {
                for (const hint of ["phone", "userId", "parentUserId", "isDependent"]) delete body[hint];
                return next();
            }
            for (const hint of ["userId", "parentUserId"]) {
                if (!body[hint]) continue;
                const profile = await checks.findUser(String(body[hint]));
                if (!profile || mobile10(profile.PhoneNumber) !== verifiedMobile) delete body[hint];
            }
            next();
        } catch (error: any) {
            console.error("[Users] check-email access check failed:", error?.message);
            refuse(res, 500, "The email could not be checked.");
        }
    };

export const checkEmailGuard = createCheckEmailGuard();

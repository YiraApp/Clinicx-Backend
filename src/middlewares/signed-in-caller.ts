import type { Request } from "express";
import { verifyAccessToken } from "../utils/jwt.utils.js";

/**
 * The signed-in user behind a request on a public route, or null when it carries no valid, unrevoked
 * sign-in token. The global middleware skips sign-in checks on public routes, so a handler that treats
 * signed-in and signed-out callers differently asks here.
 */
export const signedInCallerId = async (req: Request): Promise<string | null> => {
    const header = req.headers.authorization;
    const token = header?.startsWith("Bearer ") ? header.slice(7).trim() : "";
    if (!token) return null;
    const payload = verifyAccessToken(token);
    if (!payload?.userId) return null;
    const { tokenRepository } = await import("../repositories/Account/token.repository.js");
    const record = await tokenRepository.findByAccessToken(token, payload.userId);
    return record && !record.IsRevoked ? String(payload.userId) : null;
};

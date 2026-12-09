import bcrypt from "bcrypt";
import { AppDataSource } from "../../config/database.js";
import { PasswordPolicyError } from "../../utils/password-policy.js";

/**
 * Password history (WASA, Entersoft, 8 Dec 2026, finding 12: an admin reset accepted the user's previous password).
 *
 * A new password may not match the current one or the ones before it, up to PASSWORD_HISTORY_DEPTH in all. Only
 * bcrypt hashes are kept, in PasswordHistory (created at startup by MigrationService.ensureLogIndexes). Checked on
 * every password change: an admin setting a user's password, reset by email link, and the two mobile OTP resets.
 * The check runs only after the caller has proved who they are (admin login, reset link or verified OTP), so it is
 * not a way to test guesses of someone's password.
 */
export const PASSWORD_HISTORY_DEPTH = 5;

export const PASSWORD_REUSED_MESSAGE =
    `This password was used recently. Choose a password that is different from your last ${PASSWORD_HISTORY_DEPTH} passwords.`;

/** Runs a parameterised query; tests pass their own. */
export type HistoryQuery = (sql: string, params: unknown[]) => Promise<any[]>;

const dbQuery: HistoryQuery = (sql, params) => AppDataSource.query(sql, params);

/** The user's earlier password hashes, newest first (the current password is not in the table). */
export async function previousPasswordHashes(userId: string, query: HistoryQuery = dbQuery): Promise<string[]> {
    try {
        const rows = await query(
            `SELECT TOP (@1) PasswordHash FROM PasswordHistory WHERE UserId = @0 ORDER BY CreatedAt DESC, Id DESC`,
            [userId, PASSWORD_HISTORY_DEPTH - 1],
        );
        return (rows || []).map((r: any) => r.PasswordHash).filter(Boolean);
    } catch (error: any) {
        // The current password is still compared, so a database problem does not block password changes
        console.error("[PasswordHistory] Could not read the password history:", error?.message);
        return [];
    }
}

/** Refuses a password that matches the current one or one of the earlier ones (400 through PasswordPolicyError). */
export async function assertPasswordNotReused(
    user: { Id: string; PasswordHash?: string | null },
    newPassword: string,
    query: HistoryQuery = dbQuery,
): Promise<void> {
    const hashes = [user.PasswordHash, ...(await previousPasswordHashes(user.Id, query))]
        .filter((h): h is string => typeof h === "string" && h.length > 0);
    for (const hash of hashes) {
        if (await bcrypt.compare(newPassword, hash)) throw new PasswordPolicyError(PASSWORD_REUSED_MESSAGE);
    }
}

/** Keeps the password being replaced, then drops anything older than the history needs. */
export async function rememberReplacedPassword(
    userId: string,
    replacedHash: string | null | undefined,
    query: HistoryQuery = dbQuery,
): Promise<void> {
    if (!replacedHash) return;
    try {
        await query(`INSERT INTO PasswordHistory (UserId, PasswordHash) VALUES (@0, @1)`, [userId, replacedHash]);
        await query(
            `DELETE FROM PasswordHistory WHERE UserId = @0 AND Id NOT IN
                (SELECT TOP (@1) Id FROM PasswordHistory WHERE UserId = @0 ORDER BY CreatedAt DESC, Id DESC)`,
            [userId, PASSWORD_HISTORY_DEPTH - 1],
        );
    } catch (error: any) {
        console.error("[PasswordHistory] Could not record the replaced password:", error?.message);
    }
}

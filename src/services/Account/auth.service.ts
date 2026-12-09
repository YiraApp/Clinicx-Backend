import bcrypt from "bcrypt";
import { v4 as uuidv4 } from "uuid";
import { AppDataSource } from "../../config/database.js";
import { User } from "../../models/Account/user.model.js";
import { generateAccessToken, generateRefreshToken, verifyRefreshToken } from "../../utils/jwt.utils.js";
import { tokenRepository } from "../../repositories/Account/token.repository.js";
import { userRoleRepository } from "../../repositories/Account/userrole.repository.js";
import { userRepository } from "../../repositories/Account/user.repository.js";
import { passwordResetTokenRepository } from "../../repositories/Account/password-reset-token.repository.js";
import { mailService } from "../../services/Mail/mail.service.js";
import type { IAuthService } from "../../interfaces/Service/Account/IAuthService.js";
import { userOTPRepository } from "../../repositories/Account/userotp.repository.js";
import { OTPPurpose, OTPType } from "../../enums/OTPType.enum.js";
import { randomUUID } from "node:crypto";
import { assertStrongPassword, ownerOf } from "../../utils/password-policy.js";
import { assertPasswordNotReused, rememberReplacedPassword } from "./password-history.service.js";

/** The one answer to a failed sign-in, whatever the reason (WASA 8 Dec 2026, finding 2). */
export const INVALID_CREDENTIALS = "Invalid email/mobile number or password.";
/** Compared against when there is no account, so an unknown login takes as long as a wrong password. */
const DUMMY_PASSWORD_HASH = bcrypt.hashSync(randomUUID(), 10);

/**
 * Authentication service implementation.
 * Encapsulates the business logic for token lifecycle and user login.
 */
export interface LoginOtpProof {
    otp?: string;
    sessionId?: string;
    countryCode?: string;
}

export class AuthService implements IAuthService {
    private userRepository = AppDataSource.getRepository(User);

    /**
     * Checks a LOGIN one-time code against the session it was sent for.
     * The code must have been sent to the same phone or email the caller signs in with.
     * Returns the kind of contact the code was delivered to.
     */
    private async verifyLoginOtp(identity: string, proof: LoginOtpProof): Promise<OTPType> {
        const isEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(identity);
        let contact = identity.trim();
        if (!isEmail) {
            // OTP records store the bare national number, as the OTP service sends it.
            const countryCode = (proof.countryCode || "91").replace(/\D/g, "") || "91";
            const digits = contact.replace(/\D/g, "");
            contact = digits.length > 10 && digits.startsWith(countryCode)
                ? digits.slice(countryCode.length)
                : digits.length > 10 ? digits.slice(-10) : digits;
        }

        const verification = await userOTPRepository.verifyOTP(String(proof.sessionId), contact, String(proof.otp), OTPPurpose.LOGIN);
        if (!verification.success) {
            throw new Error(verification.message || "Invalid OTP.");
        }
        return verification.contactType ?? (isEmail ? OTPType.EMAIL : OTPType.MOBILE);
    }

    async login(identity: string, password?: string, roleId?: string | string[], deviceInfo?: string, ipAddress?: string, otpProof?: LoginOtpProof): Promise<{
        accessToken: string,
        refreshToken: string,
        accessTokenExpiry: Date,
        refreshTokenExpiry: Date,
        user: Partial<User> & { Roles: any[] }
    }> {
        // Find user by Email OR PhoneNumber (including inactive)
        let user = await this.userRepository.findOne({
            where: [
                { Email: identity, IsDeleted: false, IsPrimary: true },
                { PhoneNumber: identity, IsDeleted: false, IsPrimary: true }
            ]
        });

        if (!user) {
            user = await this.userRepository.findOne({
                where: [
                    { Email: identity, IsDeleted: false },
                    { PhoneNumber: identity, IsDeleted: false }
                ],
                order: { IsPrimary: "DESC", CreatedAt: "ASC" }
            });
        }

        // WASA (8 Dec 2026, finding 2): until the caller proves the account is theirs, every failure gets
        // the same answer, so the login page cannot be used to learn whether an email or mobile is
        // registered. An unknown account still costs one bcrypt comparison, so the timing matches too.
        if (!password && !(otpProof?.otp && otpProof?.sessionId)) {
            throw new Error("Password or OTP is required to sign in.");
        }
        if (!user || user.IsDeleted) {
            if (password) await bcrypt.compare(password, DUMMY_PASSWORD_HASH);
            throw new Error(INVALID_CREDENTIALS);
        }

        // Every login must prove the caller owns the account: either the password,
        // or a one-time code sent to the account's phone or email for this session.
        let otpVerifiedContactType: OTPType | undefined;
        if (password) {
            const isMatch = user.PasswordHash ? await bcrypt.compare(password, user.PasswordHash) : (await bcrypt.compare(password, DUMMY_PASSWORD_HASH), false);
            if (!isMatch) {
                throw new Error(INVALID_CREDENTIALS);
            }
        } else {
            otpVerifiedContactType = await this.verifyLoginOtp(identity, otpProof!);
        }

        // Only the account's owner learns that it is switched off.
        if (!user.Status) {
            throw new Error("Your account is inactive. Contact admin.");
        }

        // Fetch User Roles
        const userRoles = await userRoleRepository.findByUserId(user.Id);

        // Verify the requested roleId(s) are assigned before issuing a session
        if (roleId) {
            const requestedRoleIds = (Array.isArray(roleId) ? roleId : [roleId]).map(id => String(id).toUpperCase());
            const hasAnyRole = userRoles.some(ur => ur.RoleId && requestedRoleIds.includes(String(ur.RoleId).toUpperCase()));

            if (!hasAnyRole) {
                throw new Error("Specified role is not assigned to this account.");
            }
        }

        const payload = { userId: user.Id, email: user.Email };
        const accessToken = generateAccessToken(payload);
        const refreshToken = generateRefreshToken(payload);

        const expiryDate = new Date();
        expiryDate.setDate(expiryDate.getDate() + 1);

        const refreshTokenExpiry = expiryDate;
        const accessTokenExpiryMs = 24 * 60 * 60 * 1000; // Match the 24h in .env
        const accessTokenExpiry = new Date(Date.now() + accessTokenExpiryMs);

        // Always create a new session record so the user can stay logged in from multiple devices/browsers.
        await tokenRepository.createToken({
            UserId: user.Id,
            AccessToken: accessToken,
            RefreshToken: refreshToken,
            AccessTokenExpiry: accessTokenExpiry,
            RefreshTokenExpiry: refreshTokenExpiry,
            IsRevoked: false,
            ...(deviceInfo && { DeviceInfo: deviceInfo }),
            ...(ipAddress && { IPAddress: ipAddress })
        });

        // Update LastLoginTime. A code delivered to the phone or email proves that contact.
        user.LastLoginTime = new Date();
        if (otpVerifiedContactType === OTPType.MOBILE && !user.IsMobileVerified) {
            user.IsMobileVerified = true;
        }
        if (otpVerifiedContactType === OTPType.EMAIL && !user.IsEmailVerified) {
            user.IsEmailVerified = true;
        }
        await this.userRepository.save(user);

        // Fetch family relations by shared phone number or parentId link
        const cleanPhone = user.PhoneNumber ? user.PhoneNumber.replace(/\D/g, '').slice(-10) : '';
        const parentId = user.ParentUserId || user.Id;

        const familyMembers = await this.userRepository.createQueryBuilder('u')
            .where('u.IsDeleted = 0')
            .andWhere(
                '(u.Id = :userId OR u.Id = :parentId OR u.ParentUserId = :parentId OR u.ParentUserId = :userId' +
                (cleanPhone && cleanPhone.length === 10 ? ' OR RIGHT(REPLACE(u.PhoneNumber, \' \', \'\'), 10) = :cleanPhone' : '') + ')',
                { userId: user.Id, parentId, cleanPhone }
            )
            .orderBy('u.IsPrimary', 'DESC')
            .addOrderBy('u.CreatedAt', 'ASC')
            .getMany();

        let relations: any[] = [];
        if (familyMembers.length > 0) {
            // Filter family members who have at least one Patient role in UserRoles
            const patientRoles = await AppDataSource.query(
                `SELECT UserId FROM UserRoles ur
                 LEFT JOIN Roles r ON ur.RoleId = r.Id
                 WHERE ur.UserId IN (${familyMembers.map(m => `'${m.Id}'`).join(",")}) 
                   AND r.RoleName = 'Patient' 
                   AND ur.IsDeleted = 0`
            );
            const patientUserIds = new Set(patientRoles.map((r: any) => r.UserId));

            // Filter the family members list - always include the current user/query user
            const patientFamilyMembers = familyMembers.filter(m => patientUserIds.has(m.Id) || m.Id === user.Id);

            if (patientFamilyMembers.length > 0) {
                const primaryMember = patientFamilyMembers.find(m => m.IsPrimary) || patientFamilyMembers.find(m => m.Id === parentId) || patientFamilyMembers.find(m => m.Id === user.Id) || patientFamilyMembers[0]!;
                const childMembers = patientFamilyMembers.filter(m => m.Id !== primaryMember.Id);

                relations = [{
                    id: primaryMember.Id,
                    firstName: primaryMember.FirstName,
                    lastName: primaryMember.LastName,
                    name: `${primaryMember.FirstName || ""} ${primaryMember.LastName || ""}`.trim(),
                    phone: primaryMember.PhoneNumber,
                    email: primaryMember.Email,
                    gender: primaryMember.Gender,
                    dateOfBirth: primaryMember.DateOfBirth,
                    relation: (primaryMember.Relation && primaryMember.Relation.toLowerCase() !== "self") ? primaryMember.Relation : "Self",
                    isPrimary: primaryMember.IsPrimary,
                    relations: childMembers.map((member: User) => ({
                        id: member.Id,
                        firstName: member.FirstName,
                        lastName: member.LastName,
                        name: `${member.FirstName || ""} ${member.LastName || ""}`.trim(),
                        phone: member.PhoneNumber,
                        email: member.Email,
                        gender: member.Gender,
                        dateOfBirth: member.DateOfBirth,
                        relation: (member.Relation && member.Relation.toLowerCase() !== "self") ? member.Relation : (member.IsPrimary ? "Self" : "Dependent"),
                        isPrimary: member.IsPrimary
                    }))
                }];
            }
        }

        const userResponse: Partial<User> & { Roles: any[], Relations: any[] } = {
            Id: user.Id,
            IsMobileVerified: user.IsMobileVerified,
            IsEmailVerified: user.IsEmailVerified,
            Roles: userRoles.map(ur => ({
                UserRoleId: ur.UserRoleId,
                RoleId: ur.RoleId,
                RoleName: ur.Role?.RoleName ?? null,
                OrganizationId: ur.OrganizationId ?? null,
                OrganizationName: ur.Organization?.Name ?? null,
                OrganizationCode: ur.Organization?.OrgCode ?? null,
                HospitalId: ur.HospitalId ?? null,
                HospitalName: ur.Hospital?.Name ?? null,
                HospitalCode: ur.Hospital?.HospitalCode ?? null,
                Status: ur.Status
            })),
            Relations: relations
        };
        if (user.FirstName !== undefined) userResponse.FirstName = user.FirstName;
        if (user.LastName !== undefined) userResponse.LastName = user.LastName;
        if (user.Email !== undefined) userResponse.Email = user.Email;
        userResponse.PhoneNumber = user.PhoneNumber;
        if (user.CountryCode !== undefined) userResponse.CountryCode = user.CountryCode;

        return {
            accessToken,
            refreshToken,
            accessTokenExpiry,
            refreshTokenExpiry,
            user: userResponse
        };
    }

    async refreshToken(token: string): Promise<{ accessToken: string, refreshToken: string }> {
        if (!token) throw new Error("Refresh token required");

        const payload = verifyRefreshToken(token);
        if (!payload) throw new Error("Invalid refresh token");

        const tokenRecord = await tokenRepository.findByRefreshToken(token);
        if (!tokenRecord || tokenRecord.IsRevoked) {
            throw new Error("Token revoked or not found");
        }

        // Check if the token has expired in the database
        if (tokenRecord.RefreshTokenExpiry < new Date()) {
            await tokenRepository.revokeToken(tokenRecord.TokenId);
            throw new Error("Session expired, please login again");
        }

        const newPayload = { userId: tokenRecord.UserId, email: payload.email };
        const newAccessToken = generateAccessToken(newPayload);
        const newRefreshToken = generateRefreshToken(newPayload);

        const expiryDate = new Date();
        expiryDate.setDate(expiryDate.getDate() + 7);

        await tokenRepository.updateToken(tokenRecord.TokenId, {
            AccessToken: newAccessToken,
            RefreshToken: newRefreshToken,
            AccessTokenExpiry: new Date(Date.now() + 15 * 60 * 1000),
            RefreshTokenExpiry: expiryDate,
            UpdatedAt: new Date()
        });

        return { accessToken: newAccessToken, refreshToken: newRefreshToken };
    }

    async logout(token: string): Promise<void> {
        const tokenRecord = await tokenRepository.findByRefreshToken(token);
        if (tokenRecord) {
            await tokenRepository.revokeToken(tokenRecord.TokenId);
        }
    }

    async forgotPassword(identity: string): Promise<{ message: string }> {
        // The same answer whether or not the account exists (WASA 8 Dec 2026, finding 2).
        const sameAnswer = { message: "If an account exists with this email or phone, a password reset link has been sent." };
        const user = await userRepository.findByEmail(identity) || await userRepository.findByPhone(identity);
        if (!user || (user as any).IsDeleted) {
            return sameAnswer;
        }

        const resetToken = uuidv4();
        const expiryTime = new Date();
        expiryTime.setHours(expiryTime.getHours() + 24);

        await passwordResetTokenRepository.invalidatePreviousTokens(user.Id);
        await passwordResetTokenRepository.create({
            UserId: user.Id,
            Token: resetToken,
            ExpiryTime: expiryTime,
            IsUsed: false
        });

        const baseUrl = (process.env.FRONTEND_URL || process.env.CLIENT_URL || "http://localhost:5173").replace(/\/+$/, "");
        const resetUrl = `${baseUrl}/reset-password/${resetToken}`;
        const expiryDateStr = expiryTime.toLocaleString("en-IN", { timeZone: "Asia/Kolkata" });

        if (user.Email) {
            mailService.sendDynamicEmail("PASSWORD_RESET_EMAIL", user.Email, {
                FirstName: user.FirstName || "User",
                LastName: user.LastName || "",
                Email: user.Email,
                RequestedDateTime: new Date().toLocaleString("en-IN", { timeZone: "Asia/Kolkata" }),
                ExpiryTime: expiryDateStr,
                ResetPasswordURL: resetUrl
            }).catch(err => console.error("[AuthService] Failed to send password reset email:", err));
        }

        return {
            message: "If an account exists with this email or phone, a password reset link has been sent."
        };
    }

    async validateResetToken(token: string): Promise<{ valid: boolean; email?: string }> {
        const resetTokenRecord = await passwordResetTokenRepository.findByToken(token);

        if (!resetTokenRecord) {
            throw new Error("Invalid or expired reset token");
        }

        if (resetTokenRecord.ExpiryTime < new Date()) {
            throw new Error("Reset token has expired");
        }

        if (resetTokenRecord.IsUsed) {
            throw new Error("Reset token has already been used");
        }

        return {
            valid: true,
            email: resetTokenRecord.User?.Email || undefined
        };
    }

    async resetPassword(token: string, newPassword: string): Promise<{ message: string }> {
        const resetTokenRecord = await passwordResetTokenRepository.findByToken(token);

        if (!resetTokenRecord) {
            throw new Error("Invalid or expired reset token");
        }

        if (resetTokenRecord.ExpiryTime < new Date()) {
            throw new Error("Reset token has expired");
        }

        if (resetTokenRecord.IsUsed) {
            throw new Error("Reset token has already been used");
        }

        // The server's password rule (WASA 8 Dec 2026, finding 8: reset took "111111")
        const user = await userRepository.findById(resetTokenRecord.UserId);
        assertStrongPassword(newPassword, ownerOf(user));
        // Not the current password or one of the last ones (WASA finding 12); the link stays usable for another try
        if (user) await assertPasswordNotReused(user, newPassword);

        const salt = await bcrypt.genSalt(10);
        const hashedPassword = await bcrypt.hash(newPassword, salt);

        await userRepository.updateUser(resetTokenRecord.UserId, {
            PasswordHash: hashedPassword
        });
        await rememberReplacedPassword(resetTokenRecord.UserId, user?.PasswordHash);

        await passwordResetTokenRepository.markAsUsed(resetTokenRecord.Id);
        await tokenRepository.revokeAllUserTokens(resetTokenRecord.UserId);

        return { message: "Password has been reset successfully" };
    }
}

// Export singleton
export const authService = new AuthService();

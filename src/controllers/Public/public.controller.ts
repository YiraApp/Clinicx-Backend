import type { Request, Response } from "express";
import { ApiResponse } from "../../utils/response.utils.js";
import { OTPPurpose } from "../../enums/OTPType.enum.js";
import { roleService } from "../../services/Account/role.service.js";
import { otpService } from "../../services/Account/otp.service.js";
import { userOTPRepository } from "../../repositories/Account/userotp.repository.js";
import { defaultOrganizationService } from "../../services/Organizations/default-organization.service.js";
import { hospitalService } from "../../services/Organizations/hospital.service.js";
import { hospitalSettingsService } from "../../services/Organizations/hospital-settings.service.js";
import { healthcareProviderService } from "../../services/Organizations/healthcare-provider.service.js";
import { patientRegistrationService } from "../../services/Organizations/patient-registration.service.js";
import { paymentService } from "../../services/Payments/payment.service.js";
import {
    LOOKUP_TOKEN_TTL_SECONDS, isPaymentLinkId, mobile10, publicBookingSettings, publicDefaultOrganization, publicDoctor, publicHospital,
    publicPaymentConfiguration, publicPaymentLink, publicProfileGroups, publicRole, publicSlot, signLookupToken,
} from "../../services/Public/public-data.js";

/**
 * /api/public: the only data the signed-out pages read. Each answer holds display fields only
 * (services/Public/public-data.ts); the full routes behind them need a login.
 */

const positiveInt = (value: unknown): number | undefined => {
    const n = Number(value);
    return Number.isInteger(n) && n > 0 ? n : undefined;
};
const isoDate = (value: unknown): string | undefined =>
    typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : undefined;
const isIndianMobile = (value: string) => /^[6-9]\d{9}$/.test(value);

/** A failure the visitor may see; anything unexpected is logged by message and answered generically. */
const fail = (res: Response, where: string, error: any, status = 500) => {
    console.error(`[Public] ${where} failed:`, error?.message || error);
    return res.status(status).json(ApiResponse.error(status === 500 ? "Something went wrong. Please try again." : error?.message));
};

export class PublicController {
    async roles(_req: Request, res: Response) {
        try {
            const roles = await roleService.getActiveRoles();
            return res.json(ApiResponse.success((roles ?? []).map(publicRole), "Roles retrieved successfully"));
        } catch (error) {
            return fail(res, "roles", error);
        }
    }

    async defaultOrganization(_req: Request, res: Response) {
        try {
            const row = await defaultOrganizationService.getActiveDefaultOrganization();
            return res.json(ApiResponse.success(publicDefaultOrganization(row), "Default organization retrieved successfully"));
        } catch (error) {
            return fail(res, "default-organization", error);
        }
    }

    /** Active hospitals of one organization, or one hospital: names and logos. */
    async hospitals(req: Request, res: Response) {
        try {
            const orgId = positiveInt(req.query.orgId);
            const hospitalId = positiveInt(req.query.hospitalId);
            const result = await hospitalService.getAllHospitals(orgId, 1, 200, false, undefined, hospitalId);
            const rows: any[] = Array.isArray(result?.hospitals) ? result.hospitals : Array.isArray(result) ? result : [];
            const hospitals = rows.filter((h) => h && h.Status !== false && !h.IsDeleted).map(publicHospital);
            return res.json(ApiResponse.success(hospitals, "Hospitals retrieved successfully"));
        } catch (error) {
            return fail(res, "hospitals", error);
        }
    }

    async bookingSettings(req: Request, res: Response) {
        const hospitalId = positiveInt(req.params.hospitalId);
        if (!hospitalId) return res.status(400).json(ApiResponse.error("Hospital ID is required."));
        try {
            const settings = await hospitalSettingsService.getSettings(hospitalId);
            return res.json(ApiResponse.success(publicBookingSettings(hospitalId, settings), "Booking settings retrieved successfully"));
        } catch (error) {
            return fail(res, "booking-settings", error);
        }
    }

    async paymentConfiguration(req: Request, res: Response) {
        const hospitalId = positiveInt(req.params.hospitalId);
        if (!hospitalId) return res.status(400).json(ApiResponse.error("Hospital ID is required."));
        try {
            const config = await paymentService.getHospitalPaymentConfiguration(hospitalId).catch(() => null);
            return res.json(ApiResponse.success(publicPaymentConfiguration(hospitalId, config), "Payment configuration retrieved successfully"));
        } catch (error) {
            return fail(res, "payment-configuration", error);
        }
    }

    /** A payment link, for the patient's /pay page: amount, doctor and the ids the order needs. */
    async paymentLink(req: Request, res: Response) {
        const transactionId = req.params.transactionId;
        if (!isPaymentLinkId(transactionId)) return res.status(404).json(ApiResponse.error("This payment link is not valid."));
        try {
            const txn = await paymentService.lookupTransaction(transactionId);
            return res.json(ApiResponse.success(publicPaymentLink(txn), "Payment link retrieved successfully"));
        } catch (error: any) {
            if (/not found/i.test(error?.message || "")) return res.status(404).json(ApiResponse.error("This payment link is not valid."));
            return fail(res, "payment-link", error);
        }
    }

    /** Active doctors of a hospital (or organization) with their public profile. */
    async doctors(req: Request, res: Response) {
        try {
            const result = await healthcareProviderService.getDoctors(1, 200, {
                organizationId: positiveInt(req.query.organizationId),
                hospitalId: positiveInt(req.query.hospitalId),
                status: true,
            });
            const rows: any[] = Array.isArray(result?.data?.data) ? result.data.data : [];
            return res.json(ApiResponse.success(rows.map(publicDoctor), "Doctors retrieved successfully"));
        } catch (error) {
            return fail(res, "doctors", error);
        }
    }

    /** A doctor's slots for a day or a range: times and availability only. */
    async slots(req: Request, res: Response) {
        try {
            const rawId = String(req.params.id ?? "");
            let providerId = positiveInt(rawId);
            let hospitalId = positiveInt(req.query.hospitalId);
            if (!providerId && /^[0-9a-f-]{36}$/i.test(rawId)) {
                // The booking page may pass the doctor's user id: resolve it the way /api/providers/:id/slots does.
                const { AppDataSource } = await import("../../config/database.js");
                const { HealthcareProvider } = await import("../../models/Organizations/healthcare-provider.model.js");
                const where: any = { UserId: rawId, IsDeleted: false };
                if (hospitalId) where.HospitalId = hospitalId;
                const provider = await AppDataSource.getRepository(HealthcareProvider).findOne({ where });
                if (provider) {
                    providerId = provider.Id;
                    hospitalId = hospitalId ?? provider.HospitalId;
                }
            }
            if (!providerId) return res.status(400).json(ApiResponse.error("Invalid doctor ID."));
            if (!hospitalId) {
                const active = await defaultOrganizationService.getActiveDefaultOrganization();
                hospitalId = active?.HospitalId;
            }
            if (!hospitalId) return res.status(400).json(ApiResponse.error("Hospital ID is required."));
            const startDate = isoDate(req.query.startDate) ?? isoDate(req.query.date) ?? new Date().toISOString().slice(0, 10);
            const endDate = isoDate(req.query.endDate) ?? startDate;
            const slots = await healthcareProviderService.getDoctorSlots(providerId, hospitalId, startDate, endDate);
            return res.json(ApiResponse.success((Array.isArray(slots) ? slots : []).map(publicSlot), "Slots retrieved successfully"));
        } catch (error) {
            return fail(res, "slots", error);
        }
    }

    /**
     * Step 1 of the patient lookup: an OTP to the mobile number. The answer is the same whether or not
     * the number has an account, so it tells a stranger nothing.
     */
    async sendLookupOtp(req: Request, res: Response) {
        const mobile = mobile10(req.body?.mobile);
        if (!isIndianMobile(mobile)) return res.status(400).json(ApiResponse.error("Enter a valid 10-digit mobile number."));
        const channel = req.body?.channel === "whatsapp" ? "whatsapp" : "sms";
        try {
            const result = await otpService.sendOTP(mobile, OTPPurpose.PATIENT_LOOKUP, "91", undefined, undefined, channel, true);
            return res.json(ApiResponse.success({ sessionId: result.sessionId, channel }, "OTP sent to your mobile number."));
        } catch (error: any) {
            console.error("[Public] patient-lookup send-otp failed:", error?.message || error);
            return res.status(502).json(ApiResponse.error("The OTP could not be sent. Please try again."));
        }
    }

    /**
     * Step 2: the OTP checked, the number's profiles (display fields only) and a 30-minute lookup token.
     * Booking or registering for one of those profiles while signed out needs that token.
     */
    async verifyLookupOtp(req: Request, res: Response) {
        const mobile = mobile10(req.body?.mobile);
        const sessionId = typeof req.body?.sessionId === "string" ? req.body.sessionId : "";
        const otp = typeof req.body?.otp === "string" ? req.body.otp.trim() : "";
        if (!isIndianMobile(mobile) || !sessionId || !/^\d{4,8}$/.test(otp)) {
            return res.status(400).json(ApiResponse.error("Mobile number, session and OTP are required."));
        }
        try {
            const verification = await userOTPRepository.verifyOTP(sessionId, mobile, otp, OTPPurpose.PATIENT_LOOKUP);
            if (!verification.success) return res.status(401).json(ApiResponse.error(verification.message || "Invalid OTP."));
            const groups = await patientRegistrationService.quickCheck({
                mobile,
                hospitalId: positiveInt(req.body?.hospitalId),
                globalSearch: true,
            });
            return res.json(ApiResponse.success({
                lookupToken: signLookupToken(mobile),
                expiresInSeconds: LOOKUP_TOKEN_TTL_SECONDS,
                groups: publicProfileGroups(groups),
            }, "Mobile number verified."));
        } catch (error) {
            return fail(res, "patient-lookup verify", error);
        }
    }
}

export const publicController = new PublicController();

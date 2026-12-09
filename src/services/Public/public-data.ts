/**
 * What the signed-out pages (login, public booking, self-registration, feedback, reviews) may read.
 *
 * WASA (Entersoft, 8 Dec 2026, finding 1, High) found the hospital, provider, role, payment-configuration
 * and patient quick-check routes answering anyone with whole records: mobile numbers, emails, addresses
 * and internal settings. Those routes now need a login (logging.middleware.ts). The signed-out pages
 * read these shapes instead, through /api/public, and each holds only the fields a page shows.
 */
import crypto from "node:crypto";
import jwt from "jsonwebtoken";

const pick = <T>(...values: T[]): T | null => {
    for (const value of values) if (value !== undefined && value !== null && value !== "") return value;
    return null;
};

/** A role, for the login page's role list and the registration pages' Patient role id. */
export const publicRole = (role: any) => ({
    Id: role?.Id ?? null,
    RoleName: role?.RoleName ?? null,
    NormalizedName: role?.NormalizedName ?? null,
});

/** The platform's default hospital: the one the public pages book into and register patients at. */
export const publicDefaultOrganization = (row: any) => row ? ({
    OrganizationId: row.OrganizationId ?? null,
    OrganizationName: row.OrganizationName ?? null,
    HospitalId: row.HospitalId ?? null,
    HospitalName: row.HospitalName ?? null,
}) : null;

/** A hospital as the public pages list it: its name and logo. No phone, email, address or city. */
export const publicHospital = (hospital: any) => ({
    Id: hospital?.Id ?? null,
    Name: hospital?.Name ?? null,
    OrganizationId: hospital?.OrganizationId ?? null,
    ImageUrl: hospital?.ImageUrl ?? null,
});

/** The two hospital settings the public booking page acts on. */
export const publicBookingSettings = (hospitalId: number, settings: any) => ({
    HospitalId: hospitalId,
    OnlinePayments: Boolean(settings?.OnlinePayments),
    ConsultationFeeForPackages: Boolean(settings?.ConsultationFeeForPackages),
});

/** What the booking page needs to open Razorpay checkout: the publishable key id and the currency. */
export const publicPaymentConfiguration = (hospitalId: number, config: any) => ({
    HospitalId: hospitalId,
    RazorpayKeyId: config && config.IsActive !== false ? (config.RazorpayKeyId ?? null) : null,
    CurrencyCode: config?.CurrencyCode || "INR",
});

/** A doctor as the booking page shows one: name, photo and professional details. No phone, email, DOB or ABHA. */
export const publicDoctor = (doctor: any) => {
    const user = doctor?.User ?? doctor?.user ?? {};
    const firstName = pick(user.FirstName, doctor?.FirstName);
    const lastName = pick(user.LastName, doctor?.LastName);
    return {
        Id: doctor?.Id ?? null,
        UserId: pick(doctor?.UserId, user.Id),
        FirstName: firstName,
        LastName: lastName,
        FullName: [firstName, lastName].filter(Boolean).join(" ").trim() || null,
        PhotoUrl: pick(user.PhotoUrl, user.ImagePath, doctor?.PhotoUrl),
        Specialty: pick(doctor?.Specialty, doctor?.specialty),
        SubSpecialty: pick(doctor?.SubSpecialty, doctor?.subSpecialty),
        Department: pick(doctor?.Department, doctor?.department),
        Qualification: pick(doctor?.Qualification, doctor?.qualification),
        Experience: pick(doctor?.Experience, doctor?.experience),
        RegistrationNumber: pick(doctor?.RegistrationNumber, doctor?.registrationNumber),
        Bio: pick(doctor?.Bio, doctor?.bio),
        ConsultationFee: pick(doctor?.ConsultationFee, doctor?.consultationFee),
        hospitals: (Array.isArray(doctor?.hospitals) ? doctor.hospitals : []).map((h: any) => ({
            providerId: h?.providerId ?? null,
            hospitalId: h?.hospitalId ?? null,
            hospitalName: h?.hospitalName ?? null,
            specialty: h?.specialty ?? null,
            subSpecialty: h?.subSpecialty ?? null,
            department: h?.department ?? null,
            qualification: h?.qualification ?? null,
            experience: h?.experience ?? null,
            registrationNumber: h?.registrationNumber ?? null,
            bio: h?.bio ?? null,
            consultationFee: h?.consultationFee ?? null,
            status: h?.status ?? null,
        })),
    };
};

/** A slot's time and whether it can be booked. Never the appointment or the patient holding it. */
export const publicSlot = (slot: any) => ({
    Id: slot?.Id ?? null,
    SlotDate: slot?.SlotDate ?? null,
    StartTime: slot?.StartTime ?? null,
    EndTime: slot?.EndTime ?? null,
    IsAvailable: slot?.IsAvailable ?? null,
    IsBooked: Boolean(slot?.IsBooked),
    Status: slot?.Status ?? null,
});

/** A payment link's transaction id: TXN_ and 16 hex characters (64 random bits), as sendPaymentLink makes it. */
export const isPaymentLinkId = (value: unknown): value is string => typeof value === "string" && /^TXN_[A-F0-9]{16}$/.test(value);

/**
 * What the payment-link page (/pay/:transactionId) shows and needs to pay: the amount, the doctor, the
 * patient's first name and last initial, and the ids the order is created for. The link itself is the
 * secret, sent only to the patient, like a password-reset link.
 */
export const publicPaymentLink = (txn: any) => {
    const [first = "", ...rest] = String(txn?.patientName ?? "").trim().split(/\s+/);
    const lastInitial = rest.length ? ` ${rest[rest.length - 1]!.charAt(0)}.` : "";
    return {
        transactionId: txn?.transactionId ?? null,
        appointmentId: txn?.appointmentId ?? null,
        patientId: txn?.patientId ?? null,
        amount: txn?.amount ?? null,
        status: txn?.status ?? null,
        patientName: first ? `${first}${lastInitial}` : "Patient",
        providerName: txn?.providerName ?? null,
        date: txn?.date ?? null,
    };
};

// ---- the mobile-number lookup, after an OTP ----

/** The last 10 digits of a mobile number, the form the OTP records and Users store. */
export const mobile10 = (value: unknown): string => String(value ?? "").replace(/\D/g, "").slice(-10);

/** A profile on the verified number, as the booking and registration pages show it. */
export const publicProfile = (member: any) => member ? ({
    id: pick(member.id, member.Id),
    name: member.name ?? null,
    firstName: member.firstName ?? null,
    lastName: member.lastName ?? null,
    email: member.email ?? null,
    gender: member.gender ?? null,
    dateOfBirth: member.dateOfBirth ?? null,
    relation: member.relation ?? null,
    isPrimary: Boolean(member.isPrimary),
    tokenNumber: member.tokenNumber ?? null,
    isRegisteredAtHospital: Boolean(member.isRegisteredAtHospital),
}) : null;

/** quick-check's groups ({ primary, relations[] }) reduced to publicProfile. */
export const publicProfileGroups = (groups: any[]) =>
    (Array.isArray(groups) ? groups : []).map((group: any) => ({
        primary: publicProfile(group?.primary),
        relations: (Array.isArray(group?.relations) ? group.relations : []).map(publicProfile),
    }));

const LOOKUP_TOKEN_TYPE = "patient-lookup";
export const LOOKUP_TOKEN_TTL_SECONDS = 30 * 60;

/**
 * Its own signing key, derived from JWT_SECRET, so a lookup token can never pass as a sign-in token
 * (verifyAccessToken uses JWT_SECRET itself) and a sign-in token never passes as a lookup token.
 */
const lookupKey = (): Buffer => {
    const secret = process.env.JWT_SECRET;
    if (!secret) throw new Error("JWT_SECRET is not set");
    return crypto.createHmac("sha256", secret).update("clinicx-patient-lookup-v1").digest();
};

/** Proof, for 30 minutes, that the visitor received an OTP on this mobile number. */
export const signLookupToken = (mobile: string): string =>
    jwt.sign({ typ: LOOKUP_TOKEN_TYPE, mobile: mobile10(mobile) }, lookupKey(), { expiresIn: LOOKUP_TOKEN_TTL_SECONDS });

/** The mobile number a lookup token proves, or null when it is missing, expired, forged or for another number. */
export const verifyLookupToken = (token: unknown, mobile?: unknown): string | null => {
    if (typeof token !== "string" || !token) return null;
    try {
        const payload: any = jwt.verify(token, lookupKey());
        if (payload?.typ !== LOOKUP_TOKEN_TYPE || typeof payload.mobile !== "string" || payload.mobile.length !== 10) return null;
        if (mobile !== undefined && payload.mobile !== mobile10(mobile)) return null;
        return payload.mobile;
    } catch {
        return null;
    }
};

/** How the patient was seen, as printed on prescriptions and invoices. Only these two are shown. */
export const ONLINE_CONSULTATION = "Online Consultation";
export const IN_CLINIC = "In-Clinic";

/**
 * The visit's consultation mode, from its appointment. The appointment type ("Consultation",
 * "Without Consultation", "Follow-up"...) says what was charged, not how the patient was seen:
 * the online flag the doctor chose does.
 */
export function consultationModeLabel(appt: { IsTeleConsultation?: boolean | null; AppointmentType?: string | null }): string {
    if (appt.IsTeleConsultation) return ONLINE_CONSULTATION;
    return /tele|video|online/i.test(appt.AppointmentType ?? "") ? ONLINE_CONSULTATION : IN_CLINIC;
}

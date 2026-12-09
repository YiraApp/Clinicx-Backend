import { Router } from "express";
import { authRouter } from "./Account/auth.routes.js";
import { rolesRouter } from "./Account/roles.routes.js";
import { userRouter } from "./Account/user.routes.js";
import { otpRouter } from "./Account/otp.routes.js";
import { sidebarRouter } from "./Common/sidebar.routes.js";
import { organizationRouter } from "./Organizations/organization.routes.js";
import { defaultOrganizationRouter } from "./Organizations/default-organization.routes.js";
import { hospitalRouter } from "./Organizations/hospital.routes.js";
import { hospitalSettingsRouter } from "./Organizations/hospital-settings.routes.js";
import dashboardRouter from "./Common/dashboard.routes.js";
import { ceoDashboardRouter } from "./Common/ceo-dashboard.routes.js";
import mailRouter from "./Common/mail.routes.js";
import { apiLogRouter } from "./Logs/apilog.routes.js";
import masterRouter from "./Masters/master.routes.js";
import hospitalRegistryRouter from "./Organizations/hospital-registry.routes.js";
import { healthcareProviderRouter } from "./Organizations/healthcare-provider.routes.js";
import { patientRegistrationRouter } from "./Organizations/patient-registration.routes.js";
import fileRouter from "./Common/file.routes.js";
import consentRouter from "./Consent/consent.routes.js";
import { appointmentRouter } from "./Appointments/appointment.routes.js";
import verificationRouter from "./Appointments/verification.routes.js";
import patientQueueRouter from "./Appointments/patient-queue.routes.js";
import { clinicalNoteRouter } from "./Appointments/clinical-note.routes.js";
import { immunizationRouter, dischargeSummaryRouter, diagnosticReportRouter, wellnessRecordRouter } from "./Appointments/clinical-record.routes.js";
import patientMedicalRecordRouter from "./Appointments/patient-medical-record.routes.js";
import { clinicalSummaryRouter } from "./Appointments/clinical-summary.routes.js";
import patientPrescriptionRouter from "./Appointments/patient-prescription.routes.js";
import { medicalDocumentRouter } from "./Appointments/medical-document.routes.js";
import patientSummaryRouter from "./Appointments/patient-summary.routes.js";
import patientDashboardRouter from "./Appointments/patient-dashboard.routes.js";
import testSMSV2Routes from "./Common/test-sms-v2.routes.js";
import whatsappRouter from "./Common/whatsapp.routes.js";
import { paymentRouter } from "./Payments/payment.routes.js";
import { treatmentPlanRouter } from "./Payments/treatment-plan.routes.js";
import { meetingRedirectionRouter } from "./Appointments/meeting-redirection.routes.js";


import { snomedRouter } from "../snomed/snomed.routes.js";
import { offerBannerRouter } from "./Offers/offer-banner.routes.js";
import { pushCampaignRouter } from "./Notifications/push-campaign.routes.js";
import { feedbackRouter } from "./Feedback/feedback.routes.js";
import { dietRouter } from "./Diet/diet.routes.js";
import { abdmRouter } from "./Abdm/abdm.routes.js";
import { m2CallbackRouter } from "./Abdm/abdm-callback.routes.js";
import { hospitalLabTestRouter } from "./Organizations/hospital-lab-test.routes.js";
import { labPackageRouter } from "./LabPackages/lab-package.routes.js";
import { questionnaireRouter } from "./Organizations/questionnaire.routes.js";
import { publicRouter } from "./Public/public.routes.js";

const router = Router();

// Routes
// The signed-out pages' data, display fields only (WASA 8 Dec 2026, finding 1).
router.use("/public", publicRouter);
router.use("/auth", authRouter);
router.use("/roles", rolesRouter);
router.use("/users", userRouter);
router.use("/Account", otpRouter);
router.use("/otp", otpRouter);
router.use("/sidebar", sidebarRouter);
router.use("/organizations", organizationRouter);
router.use("/default-organizations", defaultOrganizationRouter);
router.use("/hospitals", hospitalRouter);
router.use("/hospitals", hospitalSettingsRouter);
router.use("/hospitals", hospitalLabTestRouter);
router.use("/hospitals", questionnaireRouter);
router.use("/lab-packages", labPackageRouter);
router.use("/dashboard", dashboardRouter);
// CEO dashboard: Yira System Admin only (checked in the router)
router.use("/ceo-dashboard", ceoDashboardRouter);
router.use("/mail", mailRouter);
router.use("/logs", apiLogRouter);
router.use("/masters", masterRouter);
router.use("/hospital-registry", hospitalRegistryRouter);
router.use("/providers", healthcareProviderRouter);
router.use("/patients", patientRegistrationRouter);
router.use("/files", fileRouter);
router.use("/consent", consentRouter);
router.use("/appointments", appointmentRouter);
router.use("/verification", verificationRouter);
router.use("/queue", patientQueueRouter);
router.use("/clinical-notes", clinicalNoteRouter);
router.use("/immunizations", immunizationRouter);
router.use("/discharge-summaries", dischargeSummaryRouter);
router.use("/diagnostic-reports", diagnosticReportRouter);
router.use("/wellness-records", wellnessRecordRouter);
router.use("/medical-records", patientMedicalRecordRouter);
router.use("/clinical-summary", clinicalSummaryRouter);
router.use("/prescriptions", patientPrescriptionRouter);
router.use("/medical-documents", medicalDocumentRouter);
router.use("/patient-summary", patientSummaryRouter);
router.use("/patient-dashboard", patientDashboardRouter);
router.use("/test-sms", testSMSV2Routes);
router.use("/whatsapp", whatsappRouter);
router.use("/payments", paymentRouter);
router.use("/treatment-plans", treatmentPlanRouter);
router.use("/snomed", snomedRouter);
router.use("/redirections", meetingRedirectionRouter);
router.use("/offers", offerBannerRouter);
router.use("/push-campaigns", pushCampaignRouter);
router.use("/feedback", feedbackRouter);
router.use("/diet", dietRouter);
router.use("/abdm", abdmRouter);
// ABDM calls the bridge URL + /api/v3/...: public, checked per callback
router.use("/v3", m2CallbackRouter);

router.get("/status", (req: any, res: any) => {
    res.json({ message: "API is working properly" });
});

export default router;

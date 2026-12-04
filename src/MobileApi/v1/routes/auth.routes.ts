import { Router } from "express";
import { login, sendOTP, verifyLogin, resendOTP, refreshToken, logout, forgotPassword, resetPassword, getRoleDetails, updateLatestContext, getUserData, verifyOTP, changePassword, sendSignupOtp, register } from "../controllers/auth.controller.js";
import { registerDeviceToken } from "../controllers/userdevice.controller.js";
import { getLatestAppVersion, registerNewAppVersion, getVersionAndTokenStatus } from "../controllers/app-version.controller.js";
import { getProviderDashboard, getClinicalData, getPatientsList, getPatientsFilters, getPatientOverview, getPatientProfile, getProviderProfile, updateProviderProfile, uploadProviderProfilePhoto, getSidebarMenu, toggleFavoritePatient, getFavoritePatientsList, deactivateUserAccount } from "../controllers/provider/dashboard.controller.js";
import { getAppointmentDashboard, bookAppointment, updateAppointmentStatus, rescheduleAppointment, getMobileDoctorSlots, deployMobileDoctorSlots, blockMobileDoctorSlot, getTreatmentPlans, getPatientAppointments, getPatientAccountsByPhone, addDependentPatient, getHospitalDoctors } from "../controllers/provider/appointment.controller.js";
import { mobileSnomedController } from "../controllers/snomed.controller.js";
import { mobileClinicalNoteController } from "../controllers/provider/clinical-note.controller.js";
import { mobileMedicalRecordController } from "../controllers/provider/medical-record.controller.js";
import { mobilePrescriptionController } from "../controllers/provider/prescription.controller.js";
import { mobileMedicalDocumentController } from "../controllers/provider/medical-document.controller.js";
import { patientAccessConsentController } from "../controllers/consent/patient-access-consent.controller.js";
import { profileShareController } from "../controllers/consent/profile-share.controller.js";
import { notificationController } from "../controllers/notification.controller.js";
import { hospitalController } from "../../../controllers/Organizations/hospital.controller.js";
import { mobileDoctorSuggestionController } from "../controllers/provider/doctor-suggestion.controller.js";
import { getActiveOffers, getActivePopupAd } from "../controllers/offer-banner.controller.js";
import { patientVitalsController } from "../controllers/patient-vitals.controller.js";
import { patientFitnessController } from "../controllers/patient-fitness.controller.js";
import { patientWalletController } from "../controllers/patient-wallet.controller.js";
import { patientMedicationReminderController } from "../controllers/patient-medication-reminder.controller.js";
import { upload } from "../../../middlewares/upload.middleware.js";
import { scanPrescription } from "../controllers/provider/prescription-scan.controller.js";
import { authMiddleware } from "../../../middlewares/auth.middleware.js";
import { requireYiraSystemAdmin } from "../../../middlewares/yira-system-admin.middleware.js";
import { requirePatientRecordAccess } from "../../../middlewares/patient-record-access.middleware.js";
import { paymentController } from "../../../controllers/Payments/payment.controller.js";
import { hospitalLabTestController } from "../../../controllers/Organizations/hospital-lab-test.controller.js";
import { labPackageController } from "../../../controllers/LabPackages/lab-package.controller.js";
import { patientQuestionnaireController } from "../controllers/patient-questionnaire.controller.js";
import { familyController } from "../controllers/family.controller.js";

const authRouter = Router();

authRouter.post("/login", login);
authRouter.post("/register", register);
authRouter.post("/signup-otp", sendSignupOtp);
authRouter.post("/sendotp", sendOTP);
authRouter.post("/verify-login", verifyLogin);
authRouter.post("/resend-otp", resendOTP);
authRouter.post("/refresh", refreshToken);
authRouter.post("/logout", logout);
authRouter.post("/forgot_password", forgotPassword);
authRouter.post("/verify_otp", verifyOTP);
authRouter.post("/change_password", changePassword);
authRouter.post("/reset_password", resetPassword);
authRouter.get("/roles/details", getRoleDetails);
authRouter.get("/user-data", authMiddleware, getUserData);
authRouter.get("/hospitals", authMiddleware, (req, res) => hospitalController.getAll(req, res));
authRouter.get("/hospitals/all", authMiddleware, (req, res) => hospitalController.getAll(req, res));
authRouter.post("/dashboard", authMiddleware, getProviderDashboard);
authRouter.post("/appointment-dashboard", authMiddleware, getAppointmentDashboard);
authRouter.post("/book-appointment", authMiddleware, bookAppointment);
authRouter.post("/update-appointment-status", authMiddleware, updateAppointmentStatus);
authRouter.post("/reschedule-appointment", authMiddleware, rescheduleAppointment);
authRouter.post("/doctor-slots", authMiddleware, getMobileDoctorSlots);
authRouter.post("/doctor-slots/deploy", authMiddleware, deployMobileDoctorSlots);
authRouter.post("/doctor-slots/block", authMiddleware, blockMobileDoctorSlot);
authRouter.get("/hospital-doctors", authMiddleware, getHospitalDoctors);
authRouter.post("/hospital-doctors", authMiddleware, getHospitalDoctors);
authRouter.get("/treatment-plans", authMiddleware, getTreatmentPlans);
authRouter.post("/treatment-plans", authMiddleware, getTreatmentPlans);
authRouter.post("/patient-appointments", authMiddleware, getPatientAppointments);
authRouter.post("/patients/accounts-by-phone", authMiddleware, getPatientAccountsByPhone);
authRouter.get("/patients/accounts-by-phone", authMiddleware, getPatientAccountsByPhone);
authRouter.post("/patients/add-dependent", authMiddleware, addDependentPatient);
authRouter.post("/clinical-data", authMiddleware, getClinicalData);
authRouter.post("/patients", authMiddleware, getPatientsList);
authRouter.get("/patients/filters", authMiddleware, getPatientsFilters);
authRouter.post("/favorite-patients/toggle", authMiddleware, toggleFavoritePatient);
authRouter.post("/favorite-patients/list", authMiddleware, getFavoritePatientsList);
authRouter.post("/patient/overview", authMiddleware, getPatientOverview);
authRouter.post("/patient/details", authMiddleware, getPatientProfile);
authRouter.get("/patient/vitals", authMiddleware, (req, res) => patientVitalsController.getPatientVitals(req, res));
authRouter.get("/patient/vitals/:patientId", authMiddleware, (req, res) => patientVitalsController.getPatientVitals(req, res));
authRouter.post("/patient/vitals", authMiddleware, (req, res) => patientVitalsController.recordPatientVitals(req, res));
authRouter.post("/provider/profile", authMiddleware, getProviderProfile);
authRouter.post("/provider/profile/update", authMiddleware, updateProviderProfile);
authRouter.post("/user/profile/update", authMiddleware, updateProviderProfile);
authRouter.post("/patient/profile/update", authMiddleware, updateProviderProfile);
authRouter.post("/provider/profile/upload-photo", authMiddleware, upload.single("photo"), uploadProviderProfilePhoto);
authRouter.post("/user/profile/upload-photo", authMiddleware, upload.single("photo"), uploadProviderProfilePhoto);
authRouter.post("/patient/profile/upload-photo", authMiddleware, upload.single("photo"), uploadProviderProfilePhoto);
authRouter.post("/sidebar", authMiddleware, getSidebarMenu);
authRouter.post("/latest-context", authMiddleware, updateLatestContext);
authRouter.post("/device-token", authMiddleware, registerDeviceToken);
authRouter.post("/account/deactivate", authMiddleware, deactivateUserAccount);
authRouter.get("/app-version", getLatestAppVersion);
authRouter.post("/app-version/status", getVersionAndTokenStatus);
// Setting the live app version (web Version Management): a signed-in Yira System Admin only
authRouter.post("/app-version", requireYiraSystemAdmin, registerNewAppVersion);

// SNOMED CT Search
authRouter.get("/snomed/search", authMiddleware, (req, res) => mobileSnomedController.search(req, res));

// Clinical Notes
authRouter.get("/clinical-notes/patient/:patientId", authMiddleware, requirePatientRecordAccess, (req, res) => mobileClinicalNoteController.getPatientNotes(req, res));
authRouter.post("/clinical-notes", authMiddleware, (req, res) => mobileClinicalNoteController.addNote(req, res));
authRouter.put("/clinical-notes/:id", authMiddleware, (req, res) => mobileClinicalNoteController.updateNote(req, res));
authRouter.delete("/clinical-notes/:id", authMiddleware, (req, res) => mobileClinicalNoteController.deleteNote(req, res));

// Medical Records
authRouter.get("/medical-records/patient/:patientId", authMiddleware, requirePatientRecordAccess, (req, res) => mobileMedicalRecordController.getPatientRecords(req, res));
authRouter.post("/medical-records", authMiddleware, (req, res) => mobileMedicalRecordController.addRecord(req, res));
authRouter.get("/medical-records/:id/pdf", authMiddleware, (req, res) => mobileMedicalRecordController.getRecordPdf(req, res));
authRouter.put("/medical-records/:id", authMiddleware, (req, res) => mobileMedicalRecordController.updateRecord(req, res));
authRouter.delete("/medical-records/:id", authMiddleware, (req, res) => mobileMedicalRecordController.deleteRecord(req, res));

// Prescriptions
authRouter.get("/hospitals/:hospitalId/lab-tests", authMiddleware, hospitalLabTestController.list.bind(hospitalLabTestController));
authRouter.get("/prescriptions/patient/:patientId", authMiddleware, requirePatientRecordAccess, (req, res) => mobilePrescriptionController.getPatientPrescriptions(req, res));
authRouter.post("/prescriptions", authMiddleware, (req, res) => mobilePrescriptionController.addPrescription(req, res));
authRouter.get("/prescriptions/:id/pdf", (req, res) => mobilePrescriptionController.getPrescriptionPdf(req, res));
authRouter.put("/prescriptions/:id", authMiddleware, (req, res) => mobilePrescriptionController.updatePrescription(req, res));
authRouter.get("/prescriptions/:id/revisions", authMiddleware, (req, res) => mobilePrescriptionController.getPrescriptionRevisions(req, res));
authRouter.delete("/prescriptions/:id", authMiddleware, (req, res) => mobilePrescriptionController.deletePrescription(req, res));

// Medical Documents
authRouter.get("/medical-documents/patient/:patientId", authMiddleware, requirePatientRecordAccess, (req, res) => mobileMedicalDocumentController.getPatientDocuments(req, res));
authRouter.post("/medical-documents", authMiddleware, upload.array("files"), (req, res) => mobileMedicalDocumentController.uploadDocuments(req, res));
authRouter.post("/medical-documents/report", authMiddleware, upload.array("files", 10), (req, res) => mobileMedicalDocumentController.uploadReport(req, res));
authRouter.post("/prescriptions/scan", authMiddleware, upload.single("file"), scanPrescription);
authRouter.post("/medical-documents/:id/analyze", authMiddleware, (req, res) => mobileMedicalDocumentController.analyzeDocument(req, res));
authRouter.get("/medical-documents/:id/analysis", authMiddleware, (req, res) => mobileMedicalDocumentController.getAnalysis(req, res));
authRouter.post("/medical-documents/:id/share-whatsapp", authMiddleware, (req, res) => mobileMedicalDocumentController.shareOnWhatsApp(req, res));
authRouter.delete("/medical-documents/:id", authMiddleware, (req, res) => mobileMedicalDocumentController.deleteDocument(req, res));

// Patient Medical Record Access Consents & Doctor QR Linking
authRouter.post("/doctor/connect-patient", authMiddleware, (req, res) => patientAccessConsentController.connectDoctorPatient(req, res));
authRouter.post("/patient-access/connect-by-qr", authMiddleware, (req, res) => patientAccessConsentController.connectDoctorPatient(req, res));
authRouter.post("/patient-access/request", authMiddleware, (req, res) => patientAccessConsentController.requestAccess(req, res));
authRouter.post("/patient-access/otp/send", authMiddleware, (req, res) => patientAccessConsentController.sendAccessOtp(req, res));
authRouter.post("/patient-access/otp/verify", authMiddleware, (req, res) => patientAccessConsentController.verifyAccessOtp(req, res));
authRouter.get("/patient-access/check", authMiddleware, (req, res) => patientAccessConsentController.checkAccess(req, res));
authRouter.get("/patient-access/patient-consents", authMiddleware, (req, res) => patientAccessConsentController.getPatientConsents(req, res));
authRouter.post("/patient-access/respond", authMiddleware, (req, res) => patientAccessConsentController.respondToConsent(req, res));
authRouter.post("/patient-access/grant", authMiddleware, (req, res) => profileShareController.grant(req, res));

// Share my profile: read-only web links for doctors who are not on Yira
authRouter.post("/patient/share-links", authMiddleware, (req, res) => profileShareController.create(req, res));
authRouter.get("/patient/share-links", authMiddleware, (req, res) => profileShareController.list(req, res));
authRouter.post("/patient/share-links/:id/revoke", authMiddleware, (req, res) => profileShareController.revoke(req, res));
authRouter.get("/shared-profile/:token", (req, res) => profileShareController.view(req, res));
authRouter.get("/provider/patients/:patientId/past-records", authMiddleware, (req, res) => profileShareController.pastRecords(req, res));

// In-App Notifications & Alerts
authRouter.get("/notifications", authMiddleware, notificationController.getNotifications);
authRouter.post("/notifications/test", authMiddleware, notificationController.sendTestNotification);
authRouter.post("/notifications/mark-all-read", authMiddleware, notificationController.markAllAsRead);
authRouter.delete("/notifications/clear-all", authMiddleware, notificationController.clearAll);
authRouter.post("/notifications/clear-all", authMiddleware, notificationController.clearAll);
authRouter.post("/notifications/:id/read", authMiddleware, notificationController.markAsRead);
authRouter.delete("/notifications/:id", authMiddleware, notificationController.deleteNotification);

// Doctor Suggestions
authRouter.get("/doctor-suggestions/patient/:patientId", authMiddleware, requirePatientRecordAccess, (req, res) => mobileDoctorSuggestionController.getPatientSuggestions(req, res));
authRouter.post("/doctor-suggestions", authMiddleware, upload.any(), (req, res) => mobileDoctorSuggestionController.addSuggestion(req, res));
authRouter.delete("/doctor-suggestions/:id", authMiddleware, (req, res) => mobileDoctorSuggestionController.deleteSuggestion(req, res));

// Offer Banners & Popup Ads
authRouter.get("/offers/popup", getActivePopupAd);
authRouter.get("/offers", getActiveOffers);

// Patient Fitness & Activity (Apple Health & Google Health Connect)
authRouter.post("/patient/fitness/sync", authMiddleware, (req, res) => patientFitnessController.syncFitness(req, res));
authRouter.get("/patient/fitness/summary", authMiddleware, (req, res) => patientFitnessController.getFitnessSummary(req, res));
authRouter.get("/patient/fitness/status", authMiddleware, (req, res) => patientFitnessController.getFitnessStatus(req, res));
authRouter.post("/patient/fitness/disconnect", authMiddleware, (req, res) => patientFitnessController.disconnectFitness(req, res));

// My billing and My policies (patient and family accounts only)
authRouter.get("/patient/billing", authMiddleware, (req, res) => patientWalletController.getBilling(req, res));
authRouter.post("/patient/billing", authMiddleware, upload.single("file"), (req, res) => patientWalletController.addBill(req, res));
authRouter.put("/patient/billing/:id", authMiddleware, upload.single("file"), (req, res) => patientWalletController.updateBill(req, res));
authRouter.delete("/patient/billing/:id", authMiddleware, (req, res) => patientWalletController.deleteBill(req, res));
authRouter.get("/patient/policies", authMiddleware, (req, res) => patientWalletController.getPolicies(req, res));
authRouter.post("/patient/policies", authMiddleware, upload.single("file"), (req, res) => patientWalletController.addPolicy(req, res));
authRouter.put("/patient/policies/:id", authMiddleware, upload.single("file"), (req, res) => patientWalletController.updatePolicy(req, res));
authRouter.delete("/patient/policies/:id", authMiddleware, (req, res) => patientWalletController.deletePolicy(req, res));

// Questionnaires: patients (and their family accounts) fill them in; doctors read them
authRouter.get("/patient/questionnaires", authMiddleware, (req, res) => patientQuestionnaireController.list(req, res));
authRouter.get("/patient/questionnaires/:id", authMiddleware, (req, res) => patientQuestionnaireController.get(req, res));
authRouter.post("/patient/questionnaires/:id/submit", authMiddleware, (req, res) => patientQuestionnaireController.submit(req, res));
authRouter.get("/patient/questionnaire-submissions/:id", authMiddleware, (req, res) => patientQuestionnaireController.getSubmission(req, res));
authRouter.get("/provider/patients/:patientId/questionnaires", authMiddleware, requirePatientRecordAccess, (req, res) => patientQuestionnaireController.forDoctor(req, res));
// Staff at the patient's hospital pick a questionnaire and send it to this one patient (?hospitalId / body.hospitalId).
authRouter.get("/provider/patients/:patientId/questionnaires/sendable", authMiddleware, (req, res) => patientQuestionnaireController.sendableForDoctor(req, res));
authRouter.post("/provider/patients/:patientId/questionnaires/:id/send", authMiddleware, (req, res) => patientQuestionnaireController.sendFromDoctor(req, res));

// Online Payments & Razorpay (Teleconsultation & In-Person Prepayments)
authRouter.post("/payments/create-order", authMiddleware, (req, res) => paymentController.createOrder(req, res));
authRouter.post("/payments/verify", authMiddleware, (req, res) => paymentController.verify(req, res));
authRouter.get("/payments/by-appointment/:appointmentId", authMiddleware, (req, res) => paymentController.getPaymentByAppointment(req, res));

// Patient Medication Reminders
authRouter.post("/patient/medication-reminders", authMiddleware, (req, res) => patientMedicationReminderController.saveReminder(req, res));
authRouter.get("/patient/medication-reminders", authMiddleware, (req, res) => patientMedicationReminderController.getReminders(req, res));
authRouter.delete("/patient/medication-reminders/:id", authMiddleware, (req, res) => patientMedicationReminderController.deleteReminder(req, res));
authRouter.post("/patient/medication-reminders/sync", authMiddleware, (req, res) => patientMedicationReminderController.syncReminders(req, res));

// Lab packages (patient): list by pincode, hospitals, Razorpay order + verify with the hospital's keys, my orders, reports
authRouter.post("/lab-packages", authMiddleware, labPackageController.patientPackages.bind(labPackageController));
authRouter.post("/lab-packages/hospitals", authMiddleware, labPackageController.patientHospitals.bind(labPackageController));
authRouter.post("/lab-packages/order", authMiddleware, labPackageController.patientCreateOrder.bind(labPackageController));
authRouter.post("/lab-packages/verify", authMiddleware, labPackageController.patientVerifyPayment.bind(labPackageController));
authRouter.get("/lab-packages/my-orders", authMiddleware, labPackageController.patientOrders.bind(labPackageController));
authRouter.get("/lab-packages/orders/:id/report", authMiddleware, labPackageController.patientReport.bind(labPackageController));
// Visit slots: bookable slots (for an order or a hospital), and pick/reschedule a paid order's slot
authRouter.post("/lab-packages/slots", authMiddleware, labPackageController.patientSlots.bind(labPackageController));
authRouter.post("/lab-packages/orders/:id/slot", authMiddleware, labPackageController.patientSetSlot.bind(labPackageController));
// Saved addresses to pick for sample collection, when the hospital asks for one
authRouter.post("/lab-packages/addresses", authMiddleware, labPackageController.patientAddresses.bind(labPackageController));

// Family links: link people who have their own Yira account, by family code or by request
authRouter.get("/family/code", authMiddleware, (req, res) => familyController.getCode(req, res));
authRouter.post("/family/code/refresh", authMiddleware, (req, res) => familyController.refreshCode(req, res));
authRouter.post("/family/lookup", authMiddleware, (req, res) => familyController.lookup(req, res));
authRouter.post("/family/link-with-code", authMiddleware, (req, res) => familyController.linkWithCode(req, res));
authRouter.get("/family/requests", authMiddleware, (req, res) => familyController.listRequests(req, res));
authRouter.post("/family/requests", authMiddleware, (req, res) => familyController.sendRequest(req, res));
authRouter.post("/family/requests/:id/accept", authMiddleware, (req, res) => familyController.accept(req, res));
authRouter.post("/family/requests/:id/decline", authMiddleware, (req, res) => familyController.decline(req, res));
authRouter.post("/family/requests/:id/cancel", authMiddleware, (req, res) => familyController.cancel(req, res));
authRouter.get("/family/members", authMiddleware, (req, res) => familyController.listMembers(req, res));
authRouter.delete("/family/links/:id", authMiddleware, (req, res) => familyController.removeLink(req, res));
authRouter.post("/family/links/:id/remove", authMiddleware, (req, res) => familyController.removeLink(req, res));

export { authRouter };

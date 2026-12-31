import { AppDataSource } from "../../config/database.js";
import { In } from "typeorm/index.js";
import { appointmentRepository } from "../../repositories/Appointments/appointment.repository.js";
import { healthcareProviderScheduleSlotRepository } from "../../repositories/Organizations/healthcare-provider-schedule-slot.repository.js";
import { patientQueueRepository } from "../../repositories/Appointments/patient-queue.repository.js";
import { Appointment } from "../../models/Appointments/appointment.model.js";
import { PatientQueue } from "../../models/Appointments/patient-queue.model.js";
import { PatientRegistration } from "../../models/Organizations/patient-registration.model.js";
import { PatientInsurance } from "../../models/Organizations/patient-insurance.model.js";
import { AppointmentStatus, QueueStatus } from "../../enums/appointments.js";
import { appointmentBillRepository } from "../../repositories/Payments/appointment-bill.repository.js";

import { defaultOrganizationRepository } from "../../repositories/Organizations/default-organization.repository.js";
import { zoomService } from "../Common/zoom.service.js";
import { mailService } from "../Mail/mail.service.js";
import { isOnNumber, parsePhoneQuery, toInternationalPhone } from "../../utils/phone-number.js";

export class AppointmentService {
    async bookAppointmentFromPulse(data: {
        token?: string;
        patientName?: string;
        patientPhone?: string;
        /** Country calling code of patientPhone ("1", "91"). Not sent by Pulse or older pages: India, as before. */
        countryCode?: string;
        patientEmail?: string;
        gender?: string;
        dob?: string;
        userId?: string;
        doctorId: string;
        hospitalId: number;
        orgId: number;
        slotId: number;
        appointmentDate: string;
        startTime: string;
        endTime: string;
        reason?: string;
        appointmentType?: string;
        isTeleConsultation?: boolean;
        createdBy?: string;
        reportUrl?: string;
        parsedSummary?: string;
        parentAppointmentId?: number | null;
        treatmentPlanIds?: string[];
        customTreatmentPlans?: { name: string; amount: number; description?: string }[];
        discountAmount?: number;
    }) {
        // 1. Mandatory Mobile Number check
        const rawPhone = data.patientPhone || "";
        const phoneQuery = data.countryCode ? parsePhoneQuery(rawPhone, data.countryCode) : null;
        const cleanPhone = phoneQuery?.national ?? rawPhone.replace(/[^\d]/g, "");

        if (data.countryCode ? !phoneQuery : cleanPhone.length < 10) {
            throw new Error("Patient mobile number is required to allocate or register the patient.");
        }

        // 1b. Optional Email check & format validation (only when provided)
        const rawEmail = (data.patientEmail || (data as any).email || "").trim();
        let cleanEmail: string | null = null;
        if (rawEmail) {
            const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
            if (!emailRegex.test(rawEmail)) {
                throw new Error("Please provide a valid email address.");
            }
            cleanEmail = rawEmail.toLowerCase();
        }

        if (!data.orgId || !data.hospitalId) {
            const activeDefault = await defaultOrganizationRepository.getActiveDefault();
            if (activeDefault) {
                if (!data.orgId) data.orgId = activeDefault.OrganizationId;
                if (!data.hospitalId) data.hospitalId = activeDefault.HospitalId;
            }
        }

        if (!data.orgId || !data.hospitalId) {
            throw new Error("OrganizationId and HospitalId could not be resolved.");
        }

        const { User } = await import("../../models/Account/user.model.js");
        const { UserRole } = await import("../../models/Account/userrole.model.js");
        const { Role } = await import("../../models/Account/role.model.js");
        const { v4: uuidv4 } = await import("uuid");

        const userRepo = AppDataSource.getRepository(User);
        const last10Digits = cleanPhone.slice(-10);

        // 1c. Prevent duplicate emails across different primary users (when email is provided)
        if (cleanEmail) {
            const usersWithEmail = await userRepo.createQueryBuilder("u")
                .where("u.IsDeleted = 0")
                .andWhere("u.IsPrimary = 1")
                .andWhere("LOWER(u.Email) = :email", { email: cleanEmail })
                .getMany();

            if (usersWithEmail.length > 0) {
                const belongsToDifferentPrimary = usersWithEmail.some(u => {
                    const uPhone = (u.PhoneNumber || "").replace(/\D/g, "").slice(-10);
                    if (uPhone && uPhone === last10Digits) return false;
                    if (data.userId && u.Id.toLowerCase() === data.userId.toLowerCase()) return false;
                    return true;
                });

                if (belongsToDifferentPrimary) {
                    throw new Error("This email is already registered with another account. Please use a different email address.");
                }
            }
        }

        // 2. Fetch all users registered under this phone number (Primary + Family Dependents)
        const usersOnNumber = await userRepo.createQueryBuilder("u")
            .where("u.IsDeleted = 0")
            .andWhere("(u.PhoneNumber = :phone OR u.PhoneNumber LIKE :last10)", {
                phone: cleanPhone,
                last10: `%${last10Digits}`
            })
            .orderBy("u.IsPrimary", "DESC")
            .addOrderBy("u.CreatedAt", "ASC")
            .getMany();
        // The same 10 digits in another country are someone else's number
        const existingFamilyUsers = phoneQuery ? usersOnNumber.filter(u => isOnNumber(u, phoneQuery)) : usersOnNumber;

        let targetUser: InstanceType<typeof User> | null = null;
        let isNewRegistration = false;

        if (existingFamilyUsers.length === 0) {
            // Case A: NO user exists for this phone number -> Create Primary User
            isNewRegistration = true;
            targetUser = new User();
            targetUser.Id = uuidv4();
            targetUser.IsPrimary = true;
            targetUser.Relation = "Self";

            const nameParts = (data.patientName || "Pulse Patient").trim().split(" ");
            targetUser.FirstName = nameParts[0];
            targetUser.LastName = nameParts.slice(1).join(" ") || "";
            targetUser.Email = cleanEmail;
            targetUser.PhoneNumber = cleanPhone;
            targetUser.CountryCode = phoneQuery?.code ?? "91";
            targetUser.Gender = data.gender || null;
            targetUser.DateOfBirth = data.dob || null;
            targetUser.Status = true;
            targetUser.IsDeleted = false;
            await userRepo.save(targetUser);
        } else {
            // Case B: Primary User exists for this phone number!
            const parentId = (data as any).parentUserId || (data as any).ParentUserId;
            const primaryUser = (parentId ? existingFamilyUsers.find(u => u.Id.toLowerCase() === String(parentId).toLowerCase()) : null) || existingFamilyUsers.find(u => u.IsPrimary) || existingFamilyUsers[0]!;
            const reqName = (data.patientName || "").trim().toLowerCase();
            const reqEmail = (data.patientEmail || "").trim().toLowerCase();
            const reqRelation = ((data as any).relation || "").trim().toLowerCase();
            const isBookingForDependent = Boolean(parentId || (reqRelation && reqRelation !== "self"));

            // Match by explicit UserId
            if (data.userId) {
                const candidate = existingFamilyUsers.find(u => u.Id.toLowerCase() === data.userId!.toLowerCase()) || null;
                if (candidate) {
                    if (isBookingForDependent && candidate.IsPrimary) {
                        // User passed primary user ID while booking for dependent child -> ignore so dependent is created/resolved
                    } else {
                        targetUser = candidate;
                    }
                } else if (!isBookingForDependent) {
                    targetUser = await userRepo.findOne({ where: { Id: data.userId, IsDeleted: false } });
                }
            }

            // Match by Full Name among family members
            if (!targetUser && reqName) {
                targetUser = existingFamilyUsers.find(u => {
                    const fullName = `${u.FirstName || ''} ${u.LastName || ''}`.trim().toLowerCase();
                    if (isBookingForDependent) {
                        // When booking for dependent, do not match primary user
                        if (u.IsPrimary) return false;
                        return fullName === reqName;
                    }
                    return fullName === reqName;
                }) || null;
            }

            // Match by Email
            if (!targetUser && reqEmail) {
                targetUser = existingFamilyUsers.find(u => {
                    if (isBookingForDependent && u.IsPrimary) return false;
                    return u.Email && u.Email.toLowerCase() === reqEmail;
                }) || null;
            }

            // If no exact match among existing family members:
            if (!targetUser) {
                const primaryFullName = `${primaryUser.FirstName || ''} ${primaryUser.LastName || ''}`.trim().toLowerCase();
                if (!isBookingForDependent && (!reqName || reqName === primaryFullName || primaryUser.FirstName?.toLowerCase() === reqName)) {
                    targetUser = primaryUser;
                } else {
                    // Create a New User linked to the Primary User (Do NOT duplicate primary user!)
                    isNewRegistration = true;
                    targetUser = new User();
                    targetUser.Id = uuidv4();
                    targetUser.IsPrimary = false;
                    targetUser.ParentUserId = parentId || primaryUser.Id;
                    targetUser.Relation = (data as any).relation || "Family Member";

                    const nameParts = (data.patientName || "").trim().split(" ");
                    targetUser.FirstName = nameParts[0] ? nameParts[0].charAt(0).toUpperCase() + nameParts[0].slice(1) : "New User";
                    targetUser.LastName = nameParts.slice(1).join(" ") || "";
                    targetUser.Email = cleanEmail;
                    targetUser.PhoneNumber = cleanPhone;
                    targetUser.CountryCode = phoneQuery?.code ?? (primaryUser.CountryCode || "91");
                    targetUser.Gender = data.gender || null;
                    targetUser.DateOfBirth = data.dob || null;
                    targetUser.Status = true;
                    targetUser.IsDeleted = false;
                    await userRepo.save(targetUser);
                }
            }
        }

        // Accounts made here before never saved their country, so their messages went out as +91
        if (targetUser && phoneQuery && !targetUser.CountryCode && isOnNumber(targetUser, phoneQuery)) {
            targetUser.CountryCode = phoneQuery.code;
            await userRepo.update(targetUser.Id, { CountryCode: phoneQuery.code });
        }

        // Update name/email if user exists and has placeholder info
        if (targetUser && data.patientName && (!targetUser.FirstName || targetUser.FirstName === "Pulse" || targetUser.FirstName === "Patient")) {
            const nameParts = data.patientName.trim().split(" ");
            targetUser.FirstName = nameParts[0];
            targetUser.LastName = nameParts.slice(1).join(" ") || "";
            const providedEmail = (data.patientEmail || (data as any).email || "").trim();
            if (providedEmail.length > 0) {
                targetUser.Email = providedEmail.toLowerCase();
            } else if (targetUser.Email && targetUser.Email.includes("@yira.ai")) {
                targetUser.Email = null;
            }
            await userRepo.update(targetUser.Id, {
                FirstName: targetUser.FirstName,
                LastName: targetUser.LastName,
                Email: targetUser.Email
            });
        }

        // Send Welcome Credentials Email for new registrations
        if (isNewRegistration && targetUser.Email && !targetUser.Email.endsWith("@yira.ai")) {
            mailService.sendDynamicEmail("WELCOME_EMAIL", targetUser.Email, {
                FirstName: targetUser.FirstName,
                LastName: targetUser.LastName || "",
                RoleMessage: "Welcome to Yira / ClinX! Your patient account has been created via Pulse Health Camp.",
                Email: targetUser.Email,
                Password: "Registered via Health Camp",
                Role: "Patient",
                OrganizationName: "Yira Hospitals",
                LoginURL: process.env.CLIENT_URL || "https://pulse.yira.ai/"
            }).catch((mailErr: any) => {
                console.error("[Mail] Welcome email error in bookAppointmentFromPulse:", mailErr);
            });
        }

        // 3. Ensure Organization & Hospital Assignment in UserRoles & PatientRegistrations
        const userRoleRepo = AppDataSource.getRepository(UserRole);
        const patientRegRepo = AppDataSource.getRepository(PatientRegistration);
        const { patientRegistrationService } = await import("../Organizations/patient-registration.service.js");

        let isNewHospitalMapping = false;

        const existingRoleMapping = await userRoleRepo.findOne({
            where: { UserId: targetUser.Id, OrganizationId: data.orgId, HospitalId: data.hospitalId, IsDeleted: false }
        });

        if (!existingRoleMapping) {
            isNewHospitalMapping = true;
            const roleRepo = AppDataSource.getRepository(Role);
            const patientRole = await roleRepo.findOne({ where: { RoleName: "Patient" } });
            const roleId = patientRole ? patientRole.Id : "4FC67429-28AE-4106-93EF-436228282ED0";

            const userRole = new UserRole();
            userRole.UserId = targetUser.Id;
            userRole.RoleId = roleId;
            userRole.OrganizationId = data.orgId;
            userRole.HospitalId = data.hospitalId;
            userRole.Status = true;
            userRole.IsDeleted = false;
            await userRoleRepo.save(userRole);
        }

        let existingPatientReg = await patientRegRepo.findOne({
            where: { UserId: targetUser.Id, OrganizationId: data.orgId, HospitalId: data.hospitalId }
        });

        // Resolve or generate TokenNumber for the hospital (same sequence as regular registration)
        let assignedToken = existingPatientReg?.TokenNumber || null;
        if (!assignedToken) {
            try {
                const tokenData = await patientRegistrationService.getNextTokenNumber(data.hospitalId);
                assignedToken = tokenData.tokenNumber;
                console.log(`[Pulse Booking] Generated token sequence ${assignedToken} for User ${targetUser.Id} at Hospital ${data.hospitalId}`);
            } catch (tokenErr) {
                console.error("[Pulse Booking] Error generating token number:", tokenErr);
                assignedToken = `HOSP${data.hospitalId}-${new Date().getFullYear()}-${Math.floor(1000 + Math.random() * 9000)}`;
            }
        }

        if (!existingPatientReg) {
            isNewHospitalMapping = true;
            const patientReg = new PatientRegistration();
            patientReg.UserId = targetUser.Id;
            patientReg.OrganizationId = data.orgId;
            patientReg.HospitalId = data.hospitalId;
            patientReg.TokenNumber = assignedToken;
            patientReg.Status = true;
            patientReg.IsDeleted = false;
            await patientRegRepo.save(patientReg);
        } else if (!existingPatientReg.TokenNumber && assignedToken) {
            existingPatientReg.TokenNumber = assignedToken;
            await patientRegRepo.update(existingPatientReg.Id, { TokenNumber: assignedToken });
        }

        // Keep User.TokenNumber updated
        if (assignedToken && targetUser.TokenNumber !== assignedToken) {
            targetUser.TokenNumber = assignedToken;
            await userRepo.update(targetUser.Id, { TokenNumber: assignedToken });
        }

        // Trigger Patient Registration WhatsApp template ('clinic_reg') when newly registered or newly mapped to hospital
        if (isNewRegistration || isNewHospitalMapping) {
            try {
                console.log(`[Pulse Booking] Triggering clinic_reg WhatsApp template for ${targetUser.PhoneNumber} with token ${assignedToken}`);
                await patientRegistrationService.sendPatientRegistrationWhatsApp(targetUser, assignedToken || undefined);
            } catch (regErr: any) {
                console.error("[Pulse Booking] Error sending clinic_reg WhatsApp message:", regErr?.message || regErr);
            }
        }

        // 4. Book Appointment for the resolved Patient (Primary or Dependent)
        const appointment = await this.bookAppointment({
            userId: targetUser.Id,
            doctorId: data.doctorId,
            hospitalId: data.hospitalId,
            orgId: data.orgId,
            slotId: data.slotId,
            appointmentDate: data.appointmentDate,
            startTime: data.startTime,
            endTime: data.endTime,
            reason: data.reason,
            appointmentType: data.appointmentType,
            isTeleConsultation: data.isTeleConsultation,
            createdBy: data.createdBy || "PulseWhatsApp",
            parentAppointmentId: data.parentAppointmentId || null,
            treatmentPlanIds: data.treatmentPlanIds || [],
            customTreatmentPlans: data.customTreatmentPlans || [],
            discountAmount: data.discountAmount || 0
        });

        // 5. If Report Blob URL is provided from Pulse, save into MedicalDocuments (Patient Records UI) & PostVisitDocuments tables
        const reportUrl = data.reportUrl || (data as any).ReportUrl || (data as any).report_url;
        if (reportUrl && appointment && appointment.Id) {
            try {
                // A. Save into MedicalDocuments table (Patient Records tab in ClinX)
                const { MedicalDocument } = await import("../../models/Appointments/medical-document.model.js");
                const { medicalDocumentRepository } = await import("../../repositories/Appointments/medical-document.repository.js");

                const medDoc = new MedicalDocument();
                medDoc.AppointmentId = appointment.Id;
                medDoc.PatientId = targetUser.Id;
                medDoc.DoctorId = appointment.DoctorId || data.doctorId;
                medDoc.OrganizationId = data.orgId;
                medDoc.HospitalId = data.hospitalId;
                medDoc.DocumentCategory = "Health Camp Report";
                medDoc.DocumentType = "Pulse Health Report";
                medDoc.FileName = `Pulse_Report_${data.token || appointment.Id}.pdf`;
                medDoc.OriginalFileName = `Pulse_Report_${data.token || appointment.Id}.pdf`;
                medDoc.BlobUrl = reportUrl;
                medDoc.MimeType = "application/pdf";
                medDoc.FileExtension = ".pdf";
                medDoc.UploadedSource = "PulseWhatsApp";
                medDoc.UploadedByUserId = targetUser.Id;
                medDoc.IsPatientUploaded = true;
                medDoc.Status = "ACTIVE";
                medDoc.IsDeleted = false;
                medDoc.CreatedAt = new Date();
                medDoc.CreatedBy = "PulseWhatsApp";

                await medicalDocumentRepository.save(medDoc);
                console.log(`[Pulse Integration] Successfully saved report Blob URL into MedicalDocuments for Appointment ID: ${appointment.Id}`);

                // B. Save into PostVisitDocuments table (Post Visit Consultation Bundle)
                const { postVisitDocumentRepository } = await import("../../repositories/Appointments/post-visit-document.repository.js");

                await postVisitDocumentRepository.create({
                    AppointmentId: appointment.Id,
                    PatientId: targetUser.Id,
                    DoctorId: appointment.DoctorId || data.doctorId,
                    OrganizationId: data.orgId,
                    HospitalId: data.hospitalId,
                    DocumentType: "Pulse Health Report",
                    FileName: `Pulse_Report_${data.token || appointment.Id}.pdf`,
                    BlobUrl: reportUrl,
                    Status: "ACTIVE",
                    IsDeleted: false,
                    CreatedAt: new Date(),
                    GeneratedAt: new Date(),
                    CreatedBy: "PulseWhatsApp"
                });
                console.log(`[Pulse Integration] Successfully saved report Blob URL into PostVisitDocuments for Appointment ID: ${appointment.Id}`);
            } catch (docErr) {
                console.error("[Pulse Integration] Error saving report URL into ClinX document tables:", docErr);
            }
        }

        // 6. If Parsed Medical Summary is provided from Pulse and is valid (not empty or generic salutation/placeholder), save into ClinicalNotes
        const rawSummary = data.parsedSummary || (data as any).ParsedSummary || (data as any).parsed_summary;
        const isValidSummary = (summary?: string): boolean => {
            if (!summary || typeof summary !== "string") return false;
            let clean = summary.trim();
            if (!clean || clean.length < 5) return false;

            // Strip leading 'Summary:', 'Patient:', 'Notes:' prefixes
            clean = clean.replace(/^(summary|patient|note|notes)\s*:\s*/i, "").trim();
            // Strip leading salutations ('Mr.', 'Mrs.', 'Ms.', 'Dr.')
            clean = clean.replace(/^(mr\.|mr|mrs\.|mrs|ms\.|ms|dr\.|dr)\s*/i, "").trim();

            if (!clean || clean.length < 8) return false;

            const lower = clean.toLowerCase();
            if (
                lower === "no parsed summary available." ||
                lower === "medical records processed successfully. key health metrics reviewed." ||
                lower === "status" ||
                lower === "status is" ||
                lower === "normal" ||
                lower === "report"
            ) {
                return false;
            }

            return true;
        };

        if (isValidSummary(rawSummary) && appointment && appointment.Id) {
            try {
                const { clinicalNoteRepository } = await import("../../repositories/Appointments/clinical-note.repository.js");
                await clinicalNoteRepository.create({
                    AppointmentId: appointment.Id,
                    PatientId: targetUser.Id,
                    DoctorId: appointment.DoctorId || data.doctorId,
                    OrganizationId: data.orgId,
                    HospitalId: data.hospitalId,
                    Notes: rawSummary.trim(),
                    CreatedBy: "Pulse AI Parser",
                    CreatedAt: new Date()
                });
                console.log(`[Pulse Integration] Successfully saved parsed summary into ClinicalNotes for Appointment ID: ${appointment.Id}`);
            } catch (noteErr) {
                console.error("[Pulse Integration] Error saving parsed summary into ClinicalNotes table:", noteErr);
            }
        }

        if (appointment) {
            (appointment as any).tokenNumber = assignedToken;
            (appointment as any).appointmentNumber = appointment.AppointmentNumber;
        }

        // Email Notification: Send booking alert if booked via public page OR if SendInfoMailToYira is enabled for this hospital
        let hospitalSendMail = false;
        try {
            if (data.hospitalId) {
                const { hospitalSettingsService } = await import("../Organizations/hospital-settings.service.js");
                const settings = await hospitalSettingsService.getSettings(data.hospitalId);
                hospitalSendMail = Boolean(settings?.SendInfoMailToYira);
            }
        } catch (settingsErr) {
            // Ignore settings fetch error
        }

        if (data.createdBy === "DefaultOrgPublicBooking" || hospitalSendMail) {
            try {
                await this.sendPublicBookingNotificationEmail({
                    appointment,
                    targetUser,
                    data,
                    assignedToken
                });
            } catch (notifyErr: any) {
                console.error("[Booking Notification to Yira] Failed to send email notification:", notifyErr?.message || notifyErr);
            }
        }

        return {
            patient: {
                userId: targetUser.Id,
                fullName: `${targetUser.FirstName} ${targetUser.LastName}`.trim(),
                phoneNumber: targetUser.PhoneNumber,
                email: targetUser.Email,
                relation: targetUser.Relation || (targetUser.IsPrimary ? "Self" : "Dependent"),
                isPrimary: targetUser.IsPrimary ?? false,
                tokenNumber: assignedToken,
                organizationId: data.orgId,
                hospitalId: data.hospitalId,
                isNewRegistration,
                isHospitalMapped: true
            },
            appointment,
            tokenNumber: assignedToken,
            appointmentNumber: appointment?.AppointmentNumber || null,
            dynamicLink: (appointment as any)?.dynamicLink || null,
            videoCallUrl: (appointment as any)?.videoCallUrl || appointment?.MeetingUrl || null,
            redirectionUrlId: (appointment as any)?.redirectionUrlId || null
        };
    }

    async bookAppointment(data: {
        userId: string;
        doctorId: string;
        hospitalId?: number;
        orgId?: number;
        slotId: number;
        appointmentDate: string;
        startTime: string;
        endTime: string;
        reason?: string;
        appointmentType?: string;
        createdBy?: string;
        isTeleConsultation?: boolean;
        status?: string;
        parentAppointmentId?: number | null;
        treatmentPlanIds?: string[];
        customTreatmentPlans?: { name: string; amount: number; description?: string }[];
        discountAmount?: number;
        notes?: string;
    }): Promise<Appointment> {

        if (!data.orgId || !data.hospitalId) {
            const activeDefault = await defaultOrganizationRepository.getActiveDefault();
            if (activeDefault) {
                if (!data.orgId) data.orgId = activeDefault.OrganizationId;
                if (!data.hospitalId) data.hospitalId = activeDefault.HospitalId;
            }
        }

        if (!data.orgId || !data.hospitalId) {
            throw new Error("OrganizationId and HospitalId could not be resolved.");
        }

        const orgId = data.orgId;
        const hospitalId = data.hospitalId;

        // Only Active treatment plans can be attached to a new booking
        const { treatmentPlanService } = await import("../Payments/treatment-plan.service.js");
        await treatmentPlanService.assertBookable(data.treatmentPlanIds);

        const newAppointment = await AppDataSource.transaction(async (manager) => {
            // 1. Check if slot exists and is available
            const slot = await healthcareProviderScheduleSlotRepository.findById(data.slotId);
            if (!slot) throw new Error("Slot not found.");
            if (slot.IsBooked) throw new Error("Slot is already booked.");
            if (!slot.IsAvailable) throw new Error("Slot is blocked.");

            // 1b. Check if slot date or time is in the past
            const now = new Date();
            const slotDateStr = slot.SlotDate instanceof Date 
                ? slot.SlotDate.toISOString().split('T')[0] 
                : String(slot.SlotDate).split('T')[0];
            const [y, m, d] = slotDateStr.split('-').map(Number);
            const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
            const slotDay = new Date(y, m - 1, d);

            if (slotDay < today) {
                throw new Error("Appointment booking is not allowed for past dates.");
            }
            if (slotDay.getTime() === today.getTime() && slot.StartTime) {
                let sh = 0, sm = 0;
                const match12 = slot.StartTime.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)$/i);
                if (match12) {
                    sh = parseInt(match12[1], 10);
                    sm = parseInt(match12[2], 10);
                    const ampm = match12[4].toUpperCase();
                    if (ampm === "PM" && sh < 12) sh += 12;
                    if (ampm === "AM" && sh === 12) sh = 0;
                } else {
                    const match24 = slot.StartTime.match(/^(\d{1,2}):(\d{2})/);
                    if (match24) {
                        sh = parseInt(match24[1], 10);
                        sm = parseInt(match24[2], 10);
                    }
                }
                const slotMinutes = sh * 60 + sm;
                const currentMinutes = now.getHours() * 60 + now.getMinutes();
                if (slotMinutes <= currentMinutes) {
                    throw new Error("Appointment booking is not allowed for past time slots.");
                }
            }

            // 2. Generate Meeting URL if teleconsultation
            let meetingUrl: string | undefined = undefined;
            const isTele = data.isTeleConsultation || data.appointmentType === "Teleconsult" || data.appointmentType === "TeleConsultation";
            if (isTele) {
                const appointmentDate = new Date(data.appointmentDate);
                const zoomMeeting = await zoomService.createMeeting(
                    `Consultation: ${data.reason || 'General'}`,
                    appointmentDate
                );
                meetingUrl = zoomMeeting.join_url;
            }

            // 3. Generate Appointment Number
            const appointmentDate = new Date(data.appointmentDate);
            const appointmentNumber = await appointmentRepository.getNextAppointmentNumber(
                hospitalId,
                appointmentDate
            );

            // 4. Create Appointment
            const appointment = await appointmentRepository.create({
                UserId: data.userId,
                DoctorId: data.doctorId,
                HospitalId: hospitalId,
                OrgId: orgId,
                SlotId: data.slotId,
                AppointmentDate: appointmentDate,
                StartTime: data.startTime,
                EndTime: data.endTime,
                Reason: data.reason,
                Notes: data.notes || undefined,
                AppointmentType: data.appointmentType || "Consultation",
                Status: data.status || "Scheduled",
                IsTeleConsultation: isTele,
                ParentAppointmentId: data.parentAppointmentId || null,

                MeetingUrl: meetingUrl,
                CreatedBy: data.createdBy,
                AppointmentNumber: appointmentNumber
            });

            // 5. Link Treatment Plans
            if (data.treatmentPlanIds && data.treatmentPlanIds.length > 0) {
                const { AppointmentTreatmentPlan } = await import("../../models/Payments/appointment-treatment-plan.model.js");
                const { v4: uuidv4 } = await import("uuid");
                for (const planId of data.treatmentPlanIds) {
                    const link = manager.create(AppointmentTreatmentPlan, {
                        AppointmentTreatmentPlanId: uuidv4(),
                        AppointmentId: appointment.Id,
                        TreatmentPlanId: planId,
                        CreatedAt: new Date()
                    });
                    await manager.save(link);
                }
            }

            // 5.5. Create & Link Custom Treatment Plans
            if (data.customTreatmentPlans && data.customTreatmentPlans.length > 0) {
                const { TreatmentPlan } = await import("../../models/Payments/treatment-plan.model.js");
                const { AppointmentTreatmentPlan } = await import("../../models/Payments/appointment-treatment-plan.model.js");
                const { v4: uuidv4 } = await import("uuid");
                for (const customPlan of data.customTreatmentPlans) {
                    if (!customPlan.name) continue;
                    const newPlan = manager.create(TreatmentPlan, {
                        TreatmentPlanId: uuidv4(),
                        Name: customPlan.name,
                        Description: customPlan.description || null,
                        Amount: Number(customPlan.amount || 0),
                        Status: "Active",
                        OrgId: data.orgId,
                        HospitalId: data.hospitalId,
                        IsDeleted: false,
                        CreatedAt: new Date()
                    });
                    await manager.save(newPlan);

                    const link = manager.create(AppointmentTreatmentPlan, {
                        AppointmentTreatmentPlanId: uuidv4(),
                        AppointmentId: appointment.Id,
                        TreatmentPlanId: newPlan.TreatmentPlanId,
                        CreatedAt: new Date()
                    });
                    await manager.save(link);
                }
            }

            // 6. Mark Slot as Booked: Only book slot immediately for in-clinic or free appointments
            const isOnlinePending = isTele && (data.status === "PendingPayment" || data.status === "Pending");
            if (!isOnlinePending && data.slotId) {
                await manager.update("HealthcareProviderScheduleSlots", data.slotId, {
                    IsBooked: true,
                    Status: "Booked",
                    UpdatedAt: new Date()
                });
            }

            // 7. Create/consolidate complete Appointment Bill immediately
            const { HealthcareProvider } = await import("../../models/Organizations/healthcare-provider.model.js");
            const provider = await manager.findOne(HealthcareProvider, {
                where: { UserId: data.doctorId }
            });
            const consultationFee = data.appointmentType === "Without Consultation" ? 0 : (provider?.ConsultationFee || 0);

            // If it's a follow-up, locate the root parent appointment in the chain
            let rootParentId: number | null = null;
            if (appointment.ParentAppointmentId) {
                const { Appointment: ApptModel } = await import("../../models/Appointments/appointment.model.js");
                 let currentId = appointment.ParentAppointmentId;
                 const visitedAppts = new Set<number>();
                 while (currentId) {
                     if (visitedAppts.has(currentId)) {
                         break;
                     }
                     visitedAppts.add(currentId);
                     const parentAppt = await manager.findOne(ApptModel, { where: { Id: currentId } });
                     if (parentAppt) {
                         rootParentId = parentAppt.Id;
                         currentId = parentAppt.ParentAppointmentId || 0;
                     } else {
                         break;
                     }
                 }
            }

            let billAppended = false;
            if (rootParentId) {
                const parentBill = await appointmentBillRepository.findByAppointmentId(rootParentId);
                if (parentBill) {
                    await appointmentBillRepository.appendChildItemsToBill(parentBill.AppointmentBillId, appointment.Id, {
                        consultationFee,
                        treatmentPlanIds: data.treatmentPlanIds || [],
                        customTreatmentPlans: data.customTreatmentPlans || [],
                        discountAmount: data.discountAmount || 0
                    });
                    billAppended = true;
                }
            }

            if (!billAppended) {
                await appointmentBillRepository.createBillForAppointment(appointment.Id, {
                    patientId: data.userId,
                    providerId: data.doctorId,
                    hospitalId: hospitalId,
                    consultationFee,
                    treatmentPlanIds: data.treatmentPlanIds || [],
                    customTreatmentPlans: data.customTreatmentPlans || [],
                    discountAmount: data.discountAmount || 0
                });
            }

            return appointment;
        });

        // Generate meeting redirection dynamically for teleconsultation / video call appointments
        let redirectionUrlId: string | null = null;
        let dynamicLink: string | null = null;

        try {
            const { meetingRedirectionService } = await import("./meeting-redirection.service.js");
            if (newAppointment.IsTeleConsultation || newAppointment.MeetingUrl) {
                const redirection = await meetingRedirectionService.getOrCreateRedirection({
                    AppointmentId: newAppointment.Id,
                    PatientId: newAppointment.UserId,
                    DoctorId: newAppointment.DoctorId,
                    HospitalId: newAppointment.HospitalId,
                    OrganizationId: newAppointment.OrgId,
                    MeetingUrl: newAppointment.MeetingUrl || "",
                    AppointmentDate: newAppointment.AppointmentDate,
                    StartTime: newAppointment.StartTime
                });
                if (redirection && redirection.UrlId) {
                    redirectionUrlId = redirection.UrlId;
                    const baseUrl = (process.env.FRONTEND_URL || process.env.CLIENT_URL || "http://localhost:5173").replace(/\/+$/, "");
                    dynamicLink = `${baseUrl}/redirections?urlid=${redirection.UrlId}`;
                }
            }
        } catch (redirErr) {
            console.error("[AppointmentService] Error creating meeting redirection:", redirErr);
        }

        (newAppointment as any).dynamicLink = dynamicLink;
        (newAppointment as any).videoCallUrl = dynamicLink || newAppointment.MeetingUrl || null;
        (newAppointment as any).redirectionUrlId = redirectionUrlId;

        // Async task: send WhatsApp confirmation to Patient and Doctor
        try {
            const enrichedAppointment = await appointmentRepository.findById(newAppointment.Id);
            const appt = enrichedAppointment || newAppointment;

            if (appt.Status === "PendingPayment" || appt.Status === "Pending") {
                console.log(`[AppointmentService] Appointment #${appt.Id} is ${appt.Status}. WhatsApp confirmation withheld until payment confirmation.`);
            } else {
                let apptUser: any = appt.User;
                if (!apptUser || !apptUser.PhoneNumber) {
                    const { User } = await import("../../models/Account/user.model.js");
                    apptUser = await AppDataSource.getRepository(User).findOne({ where: { Id: appt.UserId } });
                    if (apptUser) (appt as any).User = apptUser;
                }

                const { meetingRedirectionService } = await import("./meeting-redirection.service.js");
                const { whatsappService } = await import("../Common/whatsapp.service.js");

                const patientName = `${appt.User?.FirstName || ""} ${appt.User?.LastName || ""}`.trim() || "Patient";

                let doctorName = appt.Doctor 
                    ? `${appt.Doctor.FirstName || ""} ${appt.Doctor.LastName || ""}`.trim()
                    : "";

                if (!doctorName || doctorName === "N/A") {
                    try {
                        const { HealthcareProvider } = await import("../../models/Organizations/healthcare-provider.model.js");
                        const hp = await AppDataSource.getRepository(HealthcareProvider).findOne({
                            where: [{ UserId: appt.DoctorId }, { Id: Number(appt.DoctorId) || 0 }],
                            relations: ["User"]
                        });
                        if (hp && hp.User) {
                            doctorName = `${hp.User.FirstName || ""} ${hp.User.LastName || ""}`.trim();
                        } else if (hp && (hp as any).Name) {
                            doctorName = (hp as any).Name;
                        }
                    } catch {
                        // ignore
                    }
                }

                // Clean doctor name so "Dr." is not duplicated.
                // Meta WhatsApp templates (video_call_template, appointment_conformation) already include "Dr. {{2}}" in their template text.
                let cleanDoctorName = (doctorName || "").replace(/^(?:dr\.?|doctor)\s+/gi, "").trim();
                while (/^(?:dr\.?|doctor)\s+/i.test(cleanDoctorName)) {
                    cleanDoctorName = cleanDoctorName.replace(/^(?:dr\.?|doctor)\s+/i, "").trim();
                }
                if (!cleanDoctorName) cleanDoctorName = "Doctor";

                const hospitalName = appt.Hospital?.Name || "Yira Hospitals";

                const dateStr = new Date(appt.AppointmentDate).toLocaleDateString("en-IN", {
                    day: "2-digit", month: "short", year: "numeric"
                });

                const formatTime12h = (timeStr: string) => {
                    if (!timeStr) return "10:00 AM";
                    const clean = timeStr.trim();
                    if (clean.toUpperCase().includes("AM") || clean.toUpperCase().includes("PM")) {
                        return clean;
                    }
                    const parts = clean.split(":");
                    if (parts.length === 0) return clean;
                    let hour = parseInt(parts[0], 10);
                    const minute = parts.length > 1 ? parts[1].padStart(2, "0") : "00";
                    const ampm = hour >= 12 ? "PM" : "AM";
                    hour = hour % 12;
                    if (hour === 0) hour = 12;
                    return `${hour}:${minute} ${ampm}`;
                };
                const timeStr = formatTime12h(appt.StartTime || "10:00:00");

                // 1. Send WhatsApp to Patient
                if (appt.User?.PhoneNumber) {
                    try {
                        const redirection = await meetingRedirectionService.getOrCreateRedirection({
                            AppointmentId: appt.Id,
                            PatientId: appt.UserId,
                            DoctorId: appt.DoctorId,
                            HospitalId: appt.HospitalId,
                            OrganizationId: appt.OrgId,
                            MeetingUrl: appt.MeetingUrl || "",
                            AppointmentDate: appt.AppointmentDate,
                            StartTime: appt.StartTime
                        });

                        const normalizedPhone = toInternationalPhone(appt.User?.PhoneNumber, appt.User?.CountryCode);

                        // Select template based on consultation type
                        const templateName = appt.IsTeleConsultation ? "video_call_template" : "appointment_conformation";

                        const components: any[] = [
                            {
                                type: "header",
                                parameters: [
                                    { type: "text", text: hospitalName }
                                ]
                            },
                            {
                                type: "body",
                                parameters: [
                                    { type: "text", text: patientName },
                                    { type: "text", text: cleanDoctorName },
                                    { type: "text", text: hospitalName },
                                    { type: "text", text: dateStr },
                                    { type: "text", text: timeStr }
                                ]
                            }
                        ];

                        const redId = redirection?.UrlId || redirectionUrlId;
                        if (appt.IsTeleConsultation && redId) {
                            components.push({
                                type: "button",
                                sub_type: "url",
                                index: "0",
                                parameters: [
                                    { type: "text", text: redId }
                                ]
                            });
                        }

                        console.log(`[AppointmentService] Sending WhatsApp booking template '${templateName}' to ${normalizedPhone} for ${patientName} with ${doctorName}`);
                        await whatsappService.sendTemplateMessage(normalizedPhone, templateName, "en", components);
                        console.log(`[AppointmentService] WhatsApp appointment notification sent to patient ${normalizedPhone} using template ${templateName}`);
                    } catch (patientErr: any) {
                        console.error(`[AppointmentService] Error sending patient WhatsApp for appointment #${appt.Id}:`, patientErr?.message || patientErr);
                    }
                }

                // 2. Send WhatsApp to Doctor using doctor_appointment_confirmation
                try {
                    let doctorUser = appt.Doctor;
                    if ((!doctorUser || !doctorUser.PhoneNumber) && appt.DoctorId) {
                        const { User } = await import("../../models/Account/user.model.js");
                        const userRepo = AppDataSource.getRepository(User);
                        const fetchedDoctor = await userRepo.findOne({ where: { Id: appt.DoctorId } });
                        if (fetchedDoctor) doctorUser = fetchedDoctor;
                    }

                    if (doctorUser?.PhoneNumber) {
                        const normalizedDocPhone = toInternationalPhone(doctorUser.PhoneNumber, doctorUser.CountryCode);

                        let docDisplayName = `${doctorUser.FirstName || ""} ${doctorUser.LastName || ""}`.trim();
                        while (/^(?:dr\.?|doctor)\s+/i.test(docDisplayName)) {
                            docDisplayName = docDisplayName.replace(/^(?:dr\.?|doctor)\s+/i, "").trim();
                        }
                        if (!docDisplayName) docDisplayName = "Doctor";

                        const doctorComponents = [
                            {
                                type: "body",
                                parameters: [
                                    { type: "text", text: docDisplayName },
                                    { type: "text", text: hospitalName },
                                    { type: "text", text: patientName },
                                    { type: "text", text: dateStr },
                                    { type: "text", text: timeStr }
                                ]
                            }
                        ];

                        try {
                            await whatsappService.sendTemplateMessage(
                                normalizedDocPhone,
                                "doctor_appointment_confirmation",
                                "en",
                                doctorComponents
                            );
                            console.log(`[AppointmentService] WhatsApp doctor confirmation sent to Dr. ${docDisplayName} (${normalizedDocPhone}) for appointment #${appt.Id}`);
                        } catch (docTplErr) {
                            console.warn(`[AppointmentService] WhatsApp template 'doctor_appointment_confirmation' failed for doctor ${normalizedDocPhone}, sending fallback text:`, docTplErr);
                            const fallbackMessage = `Dear Dr. ${docDisplayName},\n\nYour appointment at ${hospitalName} has been confirmed.\n\nPatient: ${patientName}\nDate: ${dateStr}\nTime: ${timeStr}\n\nThank you.\nYira Clinx`;
                            await whatsappService.sendTextMessage(normalizedDocPhone, fallbackMessage);
                            console.log(`[AppointmentService] WhatsApp text fallback sent to doctor ${normalizedDocPhone}`);
                        }
                    } else {
                        console.warn(`[AppointmentService] Doctor for appointment #${appt.Id} has no phone number, skipping doctor WhatsApp.`);
                    }
                } catch (docNotifyErr: any) {
                    console.error(`[AppointmentService] Error sending doctor appointment confirmation for appointment #${appt.Id}:`, docNotifyErr?.message || docNotifyErr);
                }
            }
        } catch (err: any) {
            console.error("[AppointmentService] Error generating redirection or sending WhatsApp notification:", err?.message || err);
        }

        return newAppointment;
    }

    async attachMedicalAndInsurance(appointments: Appointment[]) {
        const userIds = [...new Set(appointments.map(a => a.UserId).filter(Boolean))];
        const appointmentIds = appointments.map(a => a.Id).filter(Boolean);
        const medicalMap = new Map<string, PatientRegistration>();
        const insuranceMap = new Map<string, PatientInsurance>();
        const plansMap = new Map<number, any[]>();

        // Registrations, insurance and treatment plans don't depend on each other: load them together.
        const loadRegistrations = async () => {
            if (userIds.length === 0) return;
            const registrations = await AppDataSource.getRepository(PatientRegistration)
                .createQueryBuilder("pr")
                .where("pr.UserId IN (:...userIds)", { userIds })
                .andWhere("pr.IsDeleted = :deleted", { deleted: false })
                .getMany();
            registrations.forEach(reg => medicalMap.set(reg.UserId.toUpperCase(), reg));
        };

        const loadInsurances = async () => {
            if (userIds.length === 0) return;
            const insurances = await AppDataSource.getRepository(PatientInsurance)
                .createQueryBuilder("ins")
                .where("ins.UserId IN (:...userIds)", { userIds })
                .andWhere("ins.IsDeleted = :deleted", { deleted: false })
                .getMany();
            insurances.forEach(ins => insuranceMap.set(ins.UserId.toUpperCase(), ins));
        };

        const loadTreatmentPlans = async () => {
            if (appointmentIds.length === 0) return;
            try {
                const { AppointmentTreatmentPlan } = await import("../../models/Payments/appointment-treatment-plan.model.js");
                const links = await AppDataSource.getRepository(AppointmentTreatmentPlan)
                    .createQueryBuilder("atp")
                    .leftJoinAndSelect("atp.TreatmentPlan", "tp")
                    .where("atp.AppointmentId IN (:...appointmentIds)", { appointmentIds })
                    .getMany();

                links.forEach(link => {
                    if (link.TreatmentPlan) {
                        const arr = plansMap.get(link.AppointmentId) || [];
                        arr.push(link.TreatmentPlan);
                        plansMap.set(link.AppointmentId, arr);
                    }
                });
            } catch (error) {
                console.error("Error attaching treatment plans:", error);
            }
        };

        await Promise.all([loadRegistrations(), loadInsurances(), loadTreatmentPlans()]);

        return appointments.map(apt => {
            const reg = medicalMap.get(apt.UserId?.toUpperCase());
            const ins = insuranceMap.get(apt.UserId?.toUpperCase());
            return {
                ...apt,
                allergies: reg?.Allergies || null,
                medicalHistory: reg?.MedicalHistory || null,
                insuranceProvider: ins?.InsuranceProvider || null,
                insuranceNumber: ins?.InsuranceNumber || null,
                treatmentPlans: plansMap.get(apt.Id) || []
            };
        });
    }

    async getDoctorAppointments(doctorId: string, dateStr: string, orgId?: number, hospitalId?: number) {
        return await appointmentRepository.getDoctorAppointments(doctorId, dateStr, orgId, hospitalId);
    }

    async getHospitalAppointments(hospitalId: number, dateStr: string) {
        return await appointmentRepository.getHospitalAppointments(hospitalId, dateStr);
    }

    async getPatientAppointments(userId: string) {
        const appointments = await appointmentRepository.getPatientAppointments(userId);
        const enrichedAppointments = await this.withDoctorSpecialty(appointments);

        return await this.attachMedicalAndInsurance(enrichedAppointments);
    }

    /**
     * Adds each appointment's doctor specialty. The doctors' provider rows are read in one query
     * (this used to be one query per appointment). A doctor with several active rows gets the one
     * with the lowest Id; the old findOne took one of them in no set order.
     */
    private async withDoctorSpecialty(appointments: Appointment[]) {
        const { HealthcareProvider } = await import("../../models/Organizations/healthcare-provider.model.js");
        const doctorIds = [...new Set(appointments.map(a => a.DoctorId).filter(Boolean))];
        const specialtyByDoctor = new Map<string, string>();
        if (doctorIds.length > 0) {
            const providers = await AppDataSource.getRepository(HealthcareProvider).find({
                where: { UserId: In(doctorIds), IsDeleted: false },
                select: { Id: true, UserId: true, Specialty: true },
                order: { Id: "ASC" }
            });
            for (const provider of providers) {
                const key = String(provider.UserId).toUpperCase();
                if (!specialtyByDoctor.has(key)) {
                    specialtyByDoctor.set(key, provider.Specialty || "General Medicine");
                }
            }
        }
        return appointments.map(appt => ({
            ...appt,
            specialty: (appt.DoctorId && specialtyByDoctor.get(String(appt.DoctorId).toUpperCase())) || "General Medicine"
        }));
    }

    async getPatientHospitalSummary(userId: string) {
        const hospitals = await appointmentRepository.getPatientHospitalSummary(userId);
        
        const allUserAppointments = await AppDataSource.getRepository(Appointment).find({
            where: { UserId: userId },
            select: ["Id", "Status"]
        });

        const stats = {
            total: allUserAppointments.length,
            confirmed: 0,
            pending: 0,
            completed: 0
        };

        for (const apt of allUserAppointments) {
            const s = apt.Status?.toLowerCase() || "";
            if (s === "confirmed" || s === "scheduled") stats.confirmed++;
            // "PendingPayment" is what the patient portal (and older app builds) save
            else if (s === "pending" || s === "paymentpending" || s === "pendingpayment") stats.pending++;
            else if (s === "completed") stats.completed++;
        }

        return {
            hospitals,
            stats
        };
    }

    async getPatientAppointmentsByHospital(userId: string, hospitalId: number) {
        const appointments = await appointmentRepository.getPatientAppointmentsByHospital(userId, hospitalId);
        const enrichedAppointments = await this.withDoctorSpecialty(appointments);

        return await this.attachMedicalAndInsurance(enrichedAppointments);
    }

    async getAppointments(filters: { orgId?: number, hospitalId?: number, userId?: string, doctorId?: string, date?: string, status?: string, startDate?: string, endDate?: string, page?: number, pageSize?: number }) {
        const { data: appointments, total } = await appointmentRepository.getAppointments(filters);
        const enriched = await this.attachMedicalAndInsurance(appointments);
        // The summary cards describe the whole selected range, not just the current page, so the status
        // breakdown is counted across every matching appointment (same filters, no pagination).
        const statusRows = await appointmentRepository.getStatusSummary(filters);
        const summary = {
            totalAppointments: total,
            totalScheduled: 0,
            totalConfirmed: 0,
            totalPaymentPending: 0,
            totalCompleted: 0
        };
        for (const row of statusRows) {
            const s = (row.status || "").toLowerCase();
            if (s === "scheduled") summary.totalScheduled += row.count;
            else if (s === "confirmed") summary.totalConfirmed += row.count;
            // "PendingPayment" is what the patient portal (and older app builds) save
            else if (s === "paymentpending" || s === "pendingpayment") summary.totalPaymentPending += row.count;
            else if (s === "completed") summary.totalCompleted += row.count;
        }
        return { data: enriched, summary, total, page: filters.page || 1, pageSize: filters.pageSize || 50 };
    }

    async cancelAppointment(appointmentId: number, slotId?: number) {
        const result = await AppDataSource.transaction(async (manager) => {
            await manager.update("Appointments", appointmentId, {
                Status: "Cancelled",
                UpdatedAt: new Date()
            });

            if (slotId) {
                await manager.update("HealthcareProviderScheduleSlots", slotId, {
                    IsBooked: false,
                    Status: "Available",
                    UpdatedAt: new Date()
                });
            } else {
                const appt = await manager.findOne(Appointment, { where: { Id: appointmentId } });
                if (appt && appt.SlotId) {
                    await manager.update("HealthcareProviderScheduleSlots", appt.SlotId, {
                        IsBooked: false,
                        Status: "Available",
                        UpdatedAt: new Date()
                    });
                }
            }
        });

        await this.closeCancelledAppointmentCharges(appointmentId);

        // Trigger WhatsApp cancellation notification (clinix_appointment_cancel)
        try {
            await this.sendAppointmentCancellationWhatsApp(appointmentId);
        } catch (err: any) {
            console.error(`[AppointmentService] Failed to send cancellation WhatsApp for appointment ${appointmentId}:`, err?.message || err);
        }

        return result;
    }

    /**
     * A cancelled visit's charges come off its bill (left as is once money was taken), so Billing does
     * not keep showing them as due. Never blocks the cancellation itself.
     */
    async closeCancelledAppointmentCharges(appointmentId: number): Promise<void> {
        try {
            const outcome = await appointmentBillRepository.cancelAppointmentCharges(appointmentId);
            if (outcome === "kept-paid") {
                console.warn(`[AppointmentService] Appointment #${appointmentId} was cancelled but its bill has payments; bill left for staff to settle.`);
            }
        } catch (err: any) {
            console.error(`[AppointmentService] Could not take cancelled appointment #${appointmentId} off its bill:`, err?.message || err);
        }
    }

    async sendAppointmentCancellationWhatsApp(appointmentId: number): Promise<any> {
        try {
            const appointmentRepo = AppDataSource.getRepository(Appointment);
            const appt = await appointmentRepo.findOne({
                where: { Id: appointmentId },
                relations: ["User", "Doctor", "Hospital"]
            });

            if (!appt) {
                console.warn(`[AppointmentService] Appointment ${appointmentId} not found for cancellation WhatsApp.`);
                return { success: false, error: "Appointment not found" };
            }

            // Find patient phone number (or parent phone if dependent)
            let phone: string | null | undefined = appt.User?.PhoneNumber;
            let phoneCountryCode: string | null | undefined = appt.User?.CountryCode;
            if (!phone && appt.User?.ParentUserId) {
                const { User } = await import("../../models/Account/user.model.js");
                const userRepo = AppDataSource.getRepository(User);
                const parent = await userRepo.findOne({ where: { Id: appt.User.ParentUserId } });
                phone = parent?.PhoneNumber;
                phoneCountryCode = parent?.CountryCode;
            }

            if (!phone) {
                console.warn(`[AppointmentService] No phone number for patient on appointment ${appointmentId}. Skipping cancellation WhatsApp.`);
                return { success: false, error: "Patient phone number not found" };
            }

            const normalizedPhone = toInternationalPhone(phone, phoneCountryCode);

            // Parameter 1: Patient Name
            const patientName = `${appt.User?.FirstName || ""} ${appt.User?.LastName || ""}`.trim() || "Valued Patient";

            // Parameter 2: Doctor Name (strip leading 'Dr.' since template says 'with Dr. {{2}}')
            let docName = `${appt.Doctor?.FirstName || ""} ${appt.Doctor?.LastName || ""}`.trim() || "Doctor";
            while (/^(?:dr\.?|doctor)\s+/i.test(docName)) {
                docName = docName.replace(/^(?:dr\.?|doctor)\s+/i, "").trim();
            }
            if (!docName) docName = "Doctor";

            // Parameter 3: Hospital Name
            const hospitalName = appt.Hospital?.Name || "Yira Hospitals";

            // Parameter 4: Scheduled Date (e.g. 09 Sep 2026)
            const dateObj = new Date(appt.AppointmentDate);
            const dateStr = !isNaN(dateObj.getTime())
                ? dateObj.toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" })
                : String(appt.AppointmentDate);

            // Parameter 5: Scheduled Time (e.g. 10:30 AM)
            let timeStr = appt.StartTime ? appt.StartTime.slice(0, 5) : "";
            if (appt.StartTime && appt.StartTime.includes(":")) {
                const [h, m] = appt.StartTime.split(":");
                const hourNum = parseInt(h, 10);
                const period = hourNum >= 12 ? "PM" : "AM";
                const displayHour = hourNum % 12 || 12;
                timeStr = `${displayHour}:${m} ${period}`;
            }

            const hospId = String(appt.HospitalId || 19);

            const components = [
                {
                    type: "body",
                    parameters: [
                        { type: "text", text: patientName },
                        { type: "text", text: docName },
                        { type: "text", text: hospitalName },
                        { type: "text", text: dateStr },
                        { type: "text", text: timeStr }
                    ]
                },
                {
                    type: "button",
                    sub_type: "url",
                    index: "0",
                    parameters: [
                        { type: "text", text: hospId }
                    ]
                }
            ];

            const { whatsappService } = await import("../Common/whatsapp.service.js");
            console.log(`[AppointmentService] Sending 'clinix_appointment_cancel' WhatsApp to ${normalizedPhone} for appointment ${appointmentId}...`);
            const result = await whatsappService.sendTemplateMessage(normalizedPhone, "clinix_appointment_cancel", "en", components);
            console.log(`[AppointmentService] ✅ Sent cancellation WhatsApp to ${normalizedPhone}:`, result?.messages?.[0]?.id || "OK");

            // Save history notification in AppNotifications
            try {
                const { AppNotification } = await import("../../models/Common/app-notification.model.js");
                const notifRepo = AppDataSource.getRepository(AppNotification);
                const notif = new AppNotification();
                notif.UserId = appt.UserId;
                notif.SenderId = appt.DoctorId || null;
                notif.Title = "Appointment Cancelled";
                notif.Body = `Your appointment with Dr. ${docName} at ${hospitalName} scheduled for ${dateStr} at ${timeStr} has been cancelled ('clinix_appointment_cancel' template sent to ${normalizedPhone})`;
                notif.Type = "WHATSAPP_APPOINTMENT_CANCEL";
                notif.ReferenceId = String(appointmentId);
                notif.Route = `/book-appointment/${hospId}`;
                notif.IsRead = false;
                notif.CreatedAt = new Date();
                await notifRepo.save(notif);
            } catch (notifErr: any) {
                console.warn("[AppointmentService] Failed to save AppNotification for cancellation:", notifErr?.message || notifErr);
            }

            return { success: true, result };
        } catch (err: any) {
            console.error(`[AppointmentService] Error in sendAppointmentCancellationWhatsApp for appointment ${appointmentId}:`, err?.message || err);
            return { success: false, error: err?.message || err };
        }
    }

    async updateAppointmentStatus(appointmentId: number, status?: string, notes?: string) {
        const result = await AppDataSource.transaction(async (manager) => {
            // Update appointment status and notes
            const updateFields: any = { UpdatedAt: new Date() };
            if (status) {
                updateFields.Status = status;
            }
            if (notes !== undefined) {
                updateFields.Notes = notes;
            }
            await manager.update(Appointment, appointmentId, updateFields);

            const statusLower = status ? status.toLowerCase() : "";

            // If status is "Arrived", add to queue if not already there
            if (statusLower === AppointmentStatus.Arrived.toLowerCase()) {
                const existingQueue = await manager.findOne(PatientQueue, { where: { AppointmentId: appointmentId } });
                if (!existingQueue) {
                    const appointment = await manager.findOne(Appointment, { 
                        where: { Id: appointmentId },
                        relations: ["Hospital"]
                    });
                    
                    if (appointment) {
                        const nextNumber = await patientQueueRepository.getNextQueueNumber(appointment.HospitalId, new Date());
                        const newQueueEntry = manager.create(PatientQueue, {
                            AppointmentId: appointmentId,
                            DoctorId: appointment.DoctorId,
                            QueueNumber: nextNumber,
                            Status: QueueStatus.Waiting,
                            AddedAt: new Date()
                        });
                        await manager.save(newQueueEntry);
                    }
                }
            }

            // If status is "In Progress", update queue status to "WithDoctor"
            if (statusLower === AppointmentStatus.InProgress.toLowerCase()) {
                const queueEntry = await manager.findOne(PatientQueue, { where: { AppointmentId: appointmentId } });
                if (queueEntry) {
                    await manager.update(PatientQueue, queueEntry.Id, { 
                        Status: QueueStatus.WithDoctor,
                        CalledAt: new Date()
                    });
                }
            }

            // If status is "Completed", update queue status
            if (statusLower === AppointmentStatus.Completed.toLowerCase()) {
                const queueEntry = await manager.findOne(PatientQueue, { where: { AppointmentId: appointmentId } });
                if (queueEntry) {
                    await manager.update(PatientQueue, queueEntry.Id, { 
                        Status: QueueStatus.Completed,
                        CompletedAt: new Date()
                    });
                }
            }

            // If status is "Cancelled", update queue status and free up schedule slot
            if (statusLower === AppointmentStatus.Cancelled.toLowerCase()) {
                const appointment = await manager.findOne(Appointment, { where: { Id: appointmentId } });
                if (appointment && appointment.SlotId) {
                    await manager.update("HealthcareProviderScheduleSlots", appointment.SlotId, {
                        IsBooked: false,
                        Status: "Available",
                        UpdatedAt: new Date()
                    });
                }
                const queueEntry = await manager.findOne(PatientQueue, { where: { AppointmentId: appointmentId } });
                if (queueEntry) {
                    await manager.update(PatientQueue, queueEntry.Id, { 
                        Status: QueueStatus.Skipped
                    });
                }
            }
        });

        if (status && status.toLowerCase() === AppointmentStatus.Cancelled.toLowerCase()) {
            await this.closeCancelledAppointmentCharges(appointmentId);
            try {
                await this.sendAppointmentCancellationWhatsApp(appointmentId);
            } catch (err: any) {
                console.error(`[AppointmentService] Failed to send cancellation WhatsApp for appointment ${appointmentId}:`, err?.message || err);
            }
        }

        return result;
    }

    async rescheduleAppointment(appointmentId: number, data: { newSlotId: number; newDoctorId: string; newDate: string; startTime: string; endTime: string }) {
        const updated = await AppDataSource.transaction(async (manager) => {
            const appointment = await manager.findOne(Appointment, { where: { Id: appointmentId } });
            if (!appointment) throw new Error("Appointment not found.");

            // 1. Release old slot (if slot exists and is changed)
            if (appointment.SlotId && appointment.SlotId !== data.newSlotId) {
                await manager.update("HealthcareProviderScheduleSlots", appointment.SlotId, {
                    IsBooked: false,
                    Status: "Available",
                    UpdatedAt: new Date()
                });
            }

            // 2. Book new slot
            await manager.update("HealthcareProviderScheduleSlots", data.newSlotId, {
                IsBooked: true,
                Status: "Booked",
                UpdatedAt: new Date()
            });

            // 3. Update appointment details
            await manager.update(Appointment, appointmentId, {
                SlotId: data.newSlotId,
                DoctorId: data.newDoctorId,
                AppointmentDate: new Date(data.newDate),
                StartTime: data.startTime,
                EndTime: data.endTime,
                UpdatedAt: new Date()
            });

            // 4. Update queue if queue exists
            const queueEntry = await manager.findOne(PatientQueue, { where: { AppointmentId: appointmentId } });
            if (queueEntry) {
                await manager.update(PatientQueue, queueEntry.Id, {
                    DoctorId: data.newDoctorId
                });
            }

            return await manager.findOne(Appointment, { where: { Id: appointmentId } });
        });

        // Async task: Send WhatsApp appointment_rescheduled notification
        try {
            const enriched = await appointmentRepository.findById(appointmentId);
            if (enriched && enriched.User?.PhoneNumber) {
                const { meetingRedirectionService } = await import("./meeting-redirection.service.js");
                const { whatsappService } = await import("../Common/whatsapp.service.js");

                const redirection = await meetingRedirectionService.getOrCreateRedirection({
                    AppointmentId: enriched.Id,
                    PatientId: enriched.UserId,
                    DoctorId: enriched.DoctorId,
                    HospitalId: enriched.HospitalId,
                    OrganizationId: enriched.OrgId,
                    MeetingUrl: enriched.MeetingUrl || "",
                    AppointmentDate: enriched.AppointmentDate,
                    StartTime: enriched.StartTime
                });

                const patientName = `${enriched.User?.FirstName || ""} ${enriched.User?.LastName || ""}`.trim() || "Patient";
                let rawDoctorName = enriched.Doctor 
                    ? `${enriched.Doctor.FirstName || ""} ${enriched.Doctor.LastName || ""}`.trim() 
                    : "";
                while (/^(?:dr\.?|doctor)\s+/i.test(rawDoctorName)) {
                    rawDoctorName = rawDoctorName.replace(/^(?:dr\.?|doctor)\s+/i, "").trim();
                }
                const doctorName = rawDoctorName ? `Dr. ${rawDoctorName}` : "your doctor";

                const dateObj = new Date(enriched.AppointmentDate);
                const dateStr = !isNaN(dateObj.getTime())
                    ? dateObj.toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" })
                    : String(enriched.AppointmentDate);

                let timeStr = enriched.StartTime ? enriched.StartTime.slice(0, 5) : "";
                if (enriched.StartTime && enriched.StartTime.includes(":")) {
                    const [h, m] = enriched.StartTime.split(":");
                    const hourNum = parseInt(h, 10);
                    const period = hourNum >= 12 ? "PM" : "AM";
                    const displayHour = hourNum % 12 || 12;
                    timeStr = `${displayHour}:${m} ${period}`;
                }

                let locationStr = enriched.Hospital?.Name || "our clinic";
                if (enriched.IsTeleConsultation) {
                    locationStr = "Online Video Consultation";
                }

                const normalizedPhone = toInternationalPhone(enriched.User.PhoneNumber, enriched.User.CountryCode);

                const components: any[] = [
                    {
                        type: "body",
                        parameters: [
                            { type: "text", text: patientName },   // {{1}}
                            { type: "text", text: doctorName },    // {{2}}
                            { type: "text", text: dateStr },        // {{3}}
                            { type: "text", text: timeStr },        // {{4}}
                            { type: "text", text: locationStr }     // {{5}}
                        ]
                    }
                ];

                if (redirection && redirection.UrlId) {
                    components.push({
                        type: "button",
                        sub_type: "url",
                        index: "0",
                        parameters: [
                            { type: "text", text: redirection.UrlId }
                        ]
                    });
                }

                await whatsappService.sendTemplateMessage(normalizedPhone, "appointment_rescheduled", "en", components);
                console.log(`[AppointmentService] WhatsApp appointment_rescheduled notification sent to ${normalizedPhone} for Appt #${enriched.Id}`);
            }
        } catch (err: any) {
            console.error("[AppointmentService] Error sending appointment_rescheduled notification:", err.message || err);
        }

        return updated;
    }

    async createInstantMeeting(topic: string = "Instant Consultation") {
        return await zoomService.createMeeting(topic);
    }

    /**
     * Sends an email notification to designated administrators/staff whenever
     * an appointment is successfully booked via the public booking portal (/book-appointment).
     */
    private async sendPublicBookingNotificationEmail(params: {
        appointment: Appointment;
        targetUser: any;
        data: any;
        assignedToken: string | null;
    }): Promise<void> {
        const { appointment, targetUser, data, assignedToken } = params;

        // Configurable recipient email list (defaults to operations@yira.ai, contact@yira.ai, expandable via .env)
        const defaultEmails = ["operations@yira.ai", "contact@yira.ai"];
        const envEmails = process.env.BOOKING_NOTIFICATION_EMAILS
            ? process.env.BOOKING_NOTIFICATION_EMAILS.split(",").map((e: string) => e.trim()).filter(Boolean)
            : [];
        const recipients = envEmails.length > 0 ? envEmails : defaultEmails;

        if (recipients.length === 0) {
            console.warn("[Public Booking Notification] No recipient emails configured.");
            return;
        }

        // Fetch related appointment details for rich email content
        let doctorName = "Assigned Doctor";
        let doctorSpecialty = "";
        let hospitalName = "Clinic";
        let hospitalAddress = "";

        try {
            const fullAppointment = await appointmentRepository.findById(appointment.Id);
            if (fullAppointment?.Doctor) {
                const docFirst = fullAppointment.Doctor.FirstName || "";
                const docLast = fullAppointment.Doctor.LastName || "";
                doctorName = `Dr. ${docFirst} ${docLast}`.trim();
            }
            if (fullAppointment?.Hospital) {
                hospitalName = fullAppointment.Hospital.Name || hospitalName;
                hospitalAddress = fullAppointment.Hospital.Address || "";
            }
        } catch (fetchErr) {
            console.warn("[Public Booking Notification] Warning loading appointment relations:", fetchErr);
        }

        // If specialty is missing, look up HealthcareProvider
        try {
            const { HealthcareProvider } = await import("../../models/Organizations/healthcare-provider.model.js");
            const providerRepo = AppDataSource.getRepository(HealthcareProvider);
            const provider = await providerRepo.findOne({
                where: { UserId: data.doctorId }
            });
            if (provider) {
                doctorSpecialty = provider.Specialty || provider.Department || "";
            }
        } catch (provErr) {
            // ignore
        }

        const patientFullName = `${targetUser?.FirstName || ""} ${targetUser?.LastName || ""}`.trim() || data.patientName || "N/A";
        const patientPhone = targetUser?.PhoneNumber || data.patientPhone || "N/A";
        const patientEmail = targetUser?.Email && !targetUser.Email.includes("@yira.ai") ? targetUser.Email : (data.patientEmail || "Not provided");
        const patientGender = targetUser?.Gender || data.gender || "Not specified";
        const patientDob = targetUser?.DateOfBirth || data.dob || "Not specified";
        let patientRelation = targetUser?.Relation || (data as any)?.relation;
        if (!patientRelation || patientRelation.toLowerCase() === "admin") {
            patientRelation = targetUser?.IsPrimary ? "Self" : "Dependent";
        }
        const tokenNumber = assignedToken || (appointment as any)?.tokenNumber || "N/A";
        const appointmentNumber = appointment?.AppointmentNumber || `#${appointment?.Id}`;
        const consultationType = data.appointmentType || (data.isTeleConsultation ? "Video Consultation" : "In-Clinic");
        const reason = data.reason || "General Consultation";
        const videoMeetingUrl = appointment?.MeetingUrl || (appointment as any)?.videoCallUrl || null;

        // Format Date
        let formattedDate = data.appointmentDate || "N/A";
        try {
            const d = new Date(data.appointmentDate);
            if (!isNaN(d.getTime())) {
                formattedDate = d.toLocaleDateString("en-IN", {
                    weekday: "short",
                    year: "numeric",
                    month: "short",
                    day: "numeric"
                });
            }
        } catch (e) {
            // fallback
        }

        // Format Time
        const formatTime12h = (timeStr?: string) => {
            if (!timeStr) return "";
            const parts = timeStr.split(":");
            if (parts.length >= 2) {
                let hour = parseInt(parts[0], 10);
                const minute = parts[1];
                const ampm = hour >= 12 ? "PM" : "AM";
                hour = hour % 12 || 12;
                return `${hour}:${minute} ${ampm}`;
            }
            return timeStr;
        };

        const formattedTime = (data.startTime && data.endTime)
            ? `${formatTime12h(data.startTime)} - ${formatTime12h(data.endTime)}`
            : (data.startTime || "N/A");

        const subject = `New Appointment: ${patientFullName} | Token: ${tokenNumber} | ${appointmentNumber}`;

        const htmlBody = `
<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>New Appointment Confirmation</title>
<style>
body { margin:0; padding:0; background:#f4f6fb; font-family: 'Segoe UI', Arial, sans-serif; }
table { border-collapse:collapse; width:100%; }
.container { max-width:520px; margin:30px auto; background:#ffffff; border-radius:12px; overflow:hidden; box-shadow:0 8px 24px rgba(0,0,0,0.08); }
.header { background: #1a23d8; background: linear-gradient(120deg, #1a23d8 0%, #3f5bff 40%, #6f8dff 100%); padding:22px 20px; text-align:center; color:#ffffff; }
.logo-3d { display:inline-block; padding:4px; border-radius:20px; background: rgba(255,255,255,0.15); border: 1px solid rgba(255,255,255,0.3); }
.logo-3d img { width:70px; display:block; filter: drop-shadow(0 4px 6px rgba(0,0,0,0.3)); }
.header h2 { margin:10px 0 0; font-size:20px; font-weight:600; color:#ffffff; }
.content { padding:25px; color:#333333; font-size:14px; line-height:1.6; }
.content h1 { text-align:center; font-size:20px; color:#1920d9; margin: 0 0 10px 0; }
.highlight { background:#f1f3ff; border-left:4px solid #1920d9; padding:12px 16px; border-radius:6px; margin:15px 0; font-size:13px; color:#1e293b; }
.token-card { background:#f1f3ff; border:2px dashed #1920d9; border-radius:8px; padding:14px 18px; text-align:center; margin:15px 0; }
.details { background:#fafafa; border:1px solid #eeeeee; border-radius:8px; padding:16px; margin-top:15px; }
.details-title { font-size:13px; font-weight:700; color:#1920d9; text-transform:uppercase; margin-bottom:10px; border-bottom:1px solid #e5e7eb; padding-bottom:6px; }
.details p { margin:6px 0; font-size:13px; }
.btn { display:inline-block; margin-top:10px; padding:10px 22px; background:#1920d9; color:#ffffff !important; text-decoration:none; border-radius:6px; font-weight:600; font-size:13px; }
.footer { background:#f4f6fb; text-align:center; padding:16px 20px; font-size:11px; color:#777; border-top:1px solid #eeeeee; }
</style>
</head>
<body style="margin:0; padding:0; background:#f4f6fb; font-family: 'Segoe UI', Arial, sans-serif;">
<table class="container" style="max-width:520px; margin:30px auto; background:#ffffff; border-radius:12px; overflow:hidden; box-shadow:0 8px 24px rgba(0,0,0,0.08); border-collapse:collapse; width:100%;">
    <tr>
        <td class="header" bgcolor="#1a23d8" style="background:#1a23d8; background: linear-gradient(120deg, #1a23d8 0%, #3f5bff 40%, #6f8dff 100%); padding:22px 20px; text-align:center; color:#ffffff;">
            <div class="logo-3d" style="display:inline-block; padding:4px; border-radius:20px; background: rgba(255,255,255,0.15); border: 1px solid rgba(255,255,255,0.3);">
                <img src="https://yiraappdev.blob.core.windows.net/adminuploadedfiles/yiraai.svg" style="width:70px; display:block; filter: drop-shadow(0 4px 6px rgba(0,0,0,0.3));" alt="Yira" />
            </div>
            <h2 style="margin:10px 0 0; font-size:20px; font-weight:600; color:#ffffff;">Yira</h2>
            <div style="font-size:12px; opacity:0.92; color:#ffffff;">New Appointment Booked</div>
        </td>
    </tr>
    <tr>
        <td class="content" style="padding:25px; color:#333333; font-size:14px; line-height:1.6;">
            <h1 style="text-align:center; font-size:20px; color:#1920d9; margin: 0 0 10px 0;">New Appointment Confirmation</h1>
            
            <div class="highlight" style="background:#f1f3ff; border-left:4px solid #1920d9; padding:12px 16px; border-radius:6px; margin:15px 0; font-size:13px; color:#1e293b;">
                A new appointment has been successfully scheduled. Details are summarized below:
            </div>

            <!-- Token Highlight Card -->
            <div class="token-card" style="background:#f1f3ff; border:2px dashed #1920d9; border-radius:8px; padding:14px 18px; text-align:center; margin:15px 0;">
                <div style="font-size:11px; font-weight:700; color:#1920d9; text-transform:uppercase; letter-spacing:0.5px;">Hospital Token Number</div>
                <div style="font-size:26px; font-weight:800; color:#1920d9; margin:4px 0;">${tokenNumber}</div>
                <div style="font-size:12px; color:#555555;">Appointment #: <strong>${appointmentNumber}</strong> &bull; Mode: <strong>${consultationType}</strong></div>
            </div>

            <!-- Patient Details -->
            <div class="details" style="background:#fafafa; border:1px solid #eeeeee; border-radius:8px; padding:16px; margin-top:15px;">
                <div class="details-title" style="font-size:13px; font-weight:700; color:#1920d9; text-transform:uppercase; margin-bottom:10px; border-bottom:1px solid #e5e7eb; padding-bottom:6px;">
                    Patient Details
                </div>
                <p style="margin:6px 0; font-size:13px;"><strong>Patient Name:</strong> ${patientFullName}</p>
                <p style="margin:6px 0; font-size:13px;"><strong>Mobile Number:</strong> <a href="tel:${patientPhone}" style="color:#1920d9; text-decoration:none;">${patientPhone}</a></p>
                <p style="margin:6px 0; font-size:13px;"><strong>Email Address:</strong> ${patientEmail}</p>
                <p style="margin:6px 0; font-size:13px;"><strong>Gender & DOB:</strong> ${patientGender} / ${patientDob}</p>
                <p style="margin:6px 0; font-size:13px;"><strong>Relationship:</strong> ${patientRelation}</p>
                <p style="margin:6px 0; font-size:13px;"><strong>Token Number:</strong> <span style="color:#1920d9; font-weight:700;">${tokenNumber}</span></p>
            </div>

            <!-- Appointment Schedule -->
            <div class="details" style="background:#fafafa; border:1px solid #eeeeee; border-radius:8px; padding:16px; margin-top:15px;">
                <div class="details-title" style="font-size:13px; font-weight:700; color:#1920d9; text-transform:uppercase; margin-bottom:10px; border-bottom:1px solid #e5e7eb; padding-bottom:6px;">
                    Appointment Schedule
                </div>
                <p style="margin:6px 0; font-size:13px;"><strong>Appointment Number:</strong> ${appointmentNumber}</p>
                <p style="margin:6px 0; font-size:13px;"><strong>Date:</strong> ${formattedDate}</p>
                <p style="margin:6px 0; font-size:13px;"><strong>Time Slot:</strong> ${formattedTime}</p>
                <p style="margin:6px 0; font-size:13px;"><strong>Consultation Mode:</strong> ${consultationType}</p>
                <p style="margin:6px 0; font-size:13px;"><strong>Reason for Visit:</strong> ${reason}</p>
                ${videoMeetingUrl ? `
                <div style="text-align:center; margin-top:14px;">
                    <a href="${videoMeetingUrl}" target="_blank" class="btn" style="display:inline-block; padding:10px 22px; background:#1920d9; color:#ffffff !important; text-decoration:none; border-radius:6px; font-weight:600; font-size:13px;">
                        Join Zoom Meeting
                    </a>
                </div>` : ''}
            </div>

            <!-- Doctor & Hospital Details -->
            <div class="details" style="background:#fafafa; border:1px solid #eeeeee; border-radius:8px; padding:16px; margin-top:15px;">
                <div class="details-title" style="font-size:13px; font-weight:700; color:#1920d9; text-transform:uppercase; margin-bottom:10px; border-bottom:1px solid #e5e7eb; padding-bottom:6px;">
                    Doctor & Hospital Details
                </div>
                <p style="margin:6px 0; font-size:13px;"><strong>Consulting Doctor:</strong> ${doctorName} ${doctorSpecialty ? `(${doctorSpecialty})` : ''}</p>
                <p style="margin:6px 0; font-size:13px;"><strong>Hospital / Clinic:</strong> ${hospitalName}</p>
                ${hospitalAddress ? `<p style="margin:6px 0; font-size:13px;"><strong>Location:</strong> ${hospitalAddress}</p>` : ''}
            </div>

            <p style="margin-top:25px; font-size:13px; color:#555555;">
                Regards,<br />
                <strong style="color:#1920d9;">Yira Health Tech Team</strong>
            </p>
        </td>
    </tr>
    <tr>
        <td class="footer" style="background:#f4f6fb; text-align:center; padding:16px 20px; font-size:11px; color:#777; border-top:1px solid #eeeeee;">
            &copy; 2026 Yira Health Tech Pvt Ltd. <br/>
            Building the future of digital healthcare with Clinicx.
        </td>
    </tr>
</table>
</body>
</html>
        `.trim();

        // Attempt batch send first, fallback to individual sends if needed
        try {
            await mailService.sendMail({
                to: recipients.join(", "),
                subject,
                body: htmlBody
            });
            console.log(`[Public Booking Notification] Notification email successfully sent to: [${recipients.join(", ")}] for appointment ${appointmentNumber}`);
        } catch (batchErr: any) {
            console.warn(`[Public Booking Notification] Batch sending failed (${batchErr?.message || batchErr}), falling back to individual sends...`);
            for (const recipient of recipients) {
                try {
                    await mailService.sendMail({
                        to: recipient,
                        subject,
                        body: htmlBody
                    });
                    console.log(`[Public Booking Notification] Email sent individually to ${recipient}`);
                } catch (singleErr: any) {
                    console.error(`[Public Booking Notification] Failed sending email to ${recipient}:`, singleErr?.message || singleErr);
                }
            }
        }
    }
}

export const appointmentService = new AppointmentService();


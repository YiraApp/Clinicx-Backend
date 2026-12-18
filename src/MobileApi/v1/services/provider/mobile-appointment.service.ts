import { AppDataSource } from "../../../../config/database.js";
import { Appointment } from "../../../../models/Appointments/appointment.model.js";
import { User } from "../../../../models/Account/user.model.js";
import { UserRole } from "../../../../models/Account/userrole.model.js";
import { Role } from "../../../../models/Account/role.model.js";
import { PatientRegistration } from "../../../../models/Organizations/patient-registration.model.js";
import { Hospital } from "../../../../models/Organizations/hospital.model.js";
import { HealthcareProvider } from "../../../../models/Organizations/healthcare-provider.model.js";
import { HealthcareProviderScheduleSlot } from "../../../../models/Organizations/healthcare-provider-schedule-slot.model.js";
import { PatientAccessConsent } from "../../../../models/Consent/patient-access-consent.model.js";
import { healthcareProviderRepository } from "../../../../repositories/Organizations/healthcare-provider.repository.js";
import { appointmentRepository } from "../../../../repositories/Appointments/appointment.repository.js";
import { AppointmentStatus } from "../../../../enums/appointments.js";
import { pushNotificationService } from "../../../../services/Notifications/push-notification.service.js";
import { whatsappService } from "../../../../services/Common/whatsapp.service.js";
import { zoomService } from "../../../../services/Common/zoom.service.js";
import { v4 as uuidv4 } from "uuid";
import { isFamilyLinked } from "../../../../middlewares/request-identity.js";
import { canManageHospital } from "../../../../utils/staff-access.js";
import { isOnNumber, parsePhoneQuery, phoneMatchSql, toInternationalPhone } from "../../../../utils/phone-number.js";
import { familyLinkService } from "../../../../services/Family/family-link.service.js";

export class MobileAppointmentService {
    async getAppointmentDashboard(
        doctorId: string,
        hospitalId: number,
        orgId: number,
        options?: { date?: string; dateFrom?: string; dateTo?: string; status?: string; search?: string }
    ): Promise<any> {
        const appointmentRepo = AppDataSource.getRepository(Appointment);

        const todayStr = options?.date || new Date().toISOString().split("T")[0];

        const userRepo = AppDataSource.getRepository(User);
        const providerRepo = AppDataSource.getRepository(HealthcareProvider);
        // Family members and provider rows don't depend on each other: read them together.
        const [dependents, doctorProviders] = await Promise.all([
            userRepo.find({ where: { ParentUserId: doctorId, IsDeleted: false } }).catch(() => [] as User[]),
            providerRepo.find({
                where: { UserId: doctorId, IsDeleted: false }
            }).catch(() => [] as HealthcareProvider[]),
        ]);
        let allFamilyUserIds = [doctorId];
        if (dependents.length > 0) {
            allFamilyUserIds.push(...dependents.map(d => d.Id));
        }

        const isDoctor = doctorProviders.length > 0;
        const affiliatedHospitalIds = doctorProviders.map(p => p.HospitalId).filter(Boolean);

        // 1. Calculate stats/counts for today (or selected date range)
        const statsQuery = appointmentRepo.createQueryBuilder("apt")
            .select("COUNT(*)", "todayCount")
            .addSelect("COUNT(CASE WHEN LOWER(apt.Status) IN ('confirmed', 'scheduled') THEN 1 END)", "confirmedCount")
            .addSelect("COUNT(CASE WHEN LOWER(apt.Status) IN ('pending', 'paymentpending', 'pendingpayment', 'requested') THEN 1 END)", "pendingCount")
            .addSelect("COUNT(CASE WHEN LOWER(apt.Status) LIKE '%complet%' THEN 1 END)", "completedCount");

        if (isDoctor) {
            statsQuery.where("apt.DoctorId = :doctorId", { doctorId });
            if (hospitalId && hospitalId > 0 && affiliatedHospitalIds.includes(hospitalId)) {
                statsQuery.andWhere("apt.HospitalId = :hospitalId", { hospitalId });
            } else if (affiliatedHospitalIds.length > 0) {
                statsQuery.andWhere("apt.HospitalId IN (:...affiliatedHospitalIds)", { affiliatedHospitalIds });
            }
            if (orgId && orgId > 0) {
                statsQuery.andWhere("(apt.OrgId = :orgId OR apt.OrgId IS NULL)", { orgId });
            }
        } else {
            statsQuery.where("(apt.DoctorId = :doctorId OR apt.UserId IN (:...allFamilyUserIds))", { doctorId, allFamilyUserIds });
            if (hospitalId && hospitalId > 0) {
                statsQuery.andWhere("(apt.HospitalId = :hospitalId OR apt.HospitalId IS NULL)", { hospitalId });
            }
            if (orgId && orgId > 0) {
                statsQuery.andWhere("(apt.OrgId = :orgId OR apt.OrgId IS NULL)", { orgId });
            }
        }
        // The counts and the list below are read together (the counts query is only started here).
        let statsPromise: Promise<any>;
        if (options?.dateFrom && options?.dateTo) {
            statsQuery.andWhere("CAST(apt.AppointmentDate AS DATE) >= :dateFrom", { dateFrom: options.dateFrom });
            statsQuery.andWhere("CAST(apt.AppointmentDate AS DATE) <= :dateTo", { dateTo: options.dateTo });
            statsPromise = statsQuery.getRawOne();
        } else if (options?.dateFrom) {
            statsQuery.andWhere("CAST(apt.AppointmentDate AS DATE) >= :dateFrom", { dateFrom: options.dateFrom });
            statsPromise = statsQuery.getRawOne();
        } else if (options?.date && options.date !== todayStr) {
            statsQuery.andWhere("CAST(apt.AppointmentDate AS DATE) = :dateStr", { dateStr: options.date });
            statsPromise = statsQuery.getRawOne();
        } else {
            // Default "Today" view (when mobile launches):
            // todayCount: strictly today's appointments
            // confirmedCount & pendingCount: active upcoming/today bookings (from today onwards)
            // completedCount: today's completed appointments
            statsPromise = statsQuery
                .select("COUNT(CASE WHEN CAST(apt.AppointmentDate AS DATE) = :todayStr THEN 1 END)", "todayCount")
                .addSelect("COUNT(CASE WHEN LOWER(apt.Status) IN ('confirmed', 'scheduled') AND CAST(apt.AppointmentDate AS DATE) >= :todayStr THEN 1 END)", "confirmedCount")
                .addSelect("COUNT(CASE WHEN LOWER(apt.Status) IN ('pending', 'paymentpending', 'pendingpayment', 'requested') AND CAST(apt.AppointmentDate AS DATE) >= :todayStr THEN 1 END)", "pendingCount")
                .addSelect("COUNT(CASE WHEN LOWER(apt.Status) LIKE '%complet%' AND CAST(apt.AppointmentDate AS DATE) = :todayStr THEN 1 END)", "completedCount")
                .setParameter("todayStr", todayStr)
                .getRawOne();
        }

        // 2. Fetch appointments list
        const query = appointmentRepo.createQueryBuilder("apt")
            .leftJoinAndSelect("apt.User", "user")
            .leftJoinAndSelect("apt.Doctor", "doctor");

        if (isDoctor) {
            query.where("apt.DoctorId = :doctorId", { doctorId });
            if (hospitalId && hospitalId > 0 && affiliatedHospitalIds.includes(hospitalId)) {
                query.andWhere("apt.HospitalId = :hospitalId", { hospitalId });
            } else if (affiliatedHospitalIds.length > 0) {
                query.andWhere("apt.HospitalId IN (:...affiliatedHospitalIds)", { affiliatedHospitalIds });
            }
            if (orgId && orgId > 0) {
                query.andWhere("(apt.OrgId = :orgId OR apt.OrgId IS NULL)", { orgId });
            }
        } else {
            query.where("(apt.DoctorId = :doctorId OR apt.UserId IN (:...allFamilyUserIds))", { doctorId, allFamilyUserIds });
            if (hospitalId && hospitalId > 0) {
                query.andWhere("(apt.HospitalId = :hospitalId OR apt.HospitalId IS NULL)", { hospitalId });
            }
            if (orgId && orgId > 0) {
                query.andWhere("(apt.OrgId = :orgId OR apt.OrgId IS NULL)", { orgId });
            }
        }

        if (options?.dateFrom && options?.dateTo) {
            query.andWhere("CAST(apt.AppointmentDate AS DATE) >= :dateFrom", { dateFrom: options.dateFrom });
            query.andWhere("CAST(apt.AppointmentDate AS DATE) <= :dateTo", { dateTo: options.dateTo });
        } else if (options?.dateFrom) {
            query.andWhere("CAST(apt.AppointmentDate AS DATE) >= :dateFrom", { dateFrom: options.dateFrom });
        } else if (options?.date) {
            query.andWhere("CAST(apt.AppointmentDate AS DATE) = :dateStr", { dateStr: options.date });
        } else {
            query.andWhere("CAST(apt.AppointmentDate AS DATE) = :todayStr", { todayStr });
        }

        if (options?.status && options.status !== "All Status") {
            const rawStatus = options.status.toLowerCase().replace(/\s+/g, "");
            query.andWhere("(LOWER(REPLACE(apt.Status, ' ', '')) = :rawStatus OR LOWER(apt.Status) = :status OR (LOWER(apt.Status) IN ('scheduled', 'confirmed') AND :rawStatus IN ('scheduled', 'confirmed')))", { 
                rawStatus, 
                status: options.status.toLowerCase() 
            });
        }

        if (options?.search && options.search.trim() !== "") {
            const searchPattern = `%${options.search.trim().toLowerCase()}%`;
            query.andWhere("(LOWER(user.FirstName) LIKE :searchPattern OR LOWER(user.LastName) LIKE :searchPattern OR LOWER(user.PhoneNumber) LIKE :searchPattern)", { searchPattern });
        }

        const [statsResult, appointments] = await Promise.all([
            statsPromise,
            query
                .orderBy("apt.StartTime", "ASC")
                .getMany(),
        ]);
        const todayCount = parseInt(statsResult?.todayCount || "0", 10);
        const confirmedCount = parseInt(statsResult?.confirmedCount || "0", 10);
        const pendingCount = parseInt(statsResult?.pendingCount || "0", 10);
        const completedCount = parseInt(statsResult?.completedCount || "0", 10);

        const formatTime12h = (timeStr: string) => {
            if (!timeStr) return "";
            const parts = timeStr.split(":");
            if (parts.length < 2) return timeStr;
            let hour = parseInt(parts[0], 10);
            const min = parts[1];
            const ampm = hour >= 12 ? "PM" : "AM";
            hour = hour % 12;
            hour = hour ? hour : 12;
            const hourStr = hour < 10 ? `0${hour}` : `${hour}`;
            return `${hourStr}:${min} ${ampm}`;
        };

        const formattedList = appointments.map((apt, index) => {
            const patientName = `${apt.User?.FirstName || ""} ${apt.User?.LastName || ""}`.trim() || "Patient";
            const doctorName = apt.Doctor ? `Dr. ${apt.Doctor.FirstName || ""} ${apt.Doctor.LastName || ""}`.trim() : "Doctor";
            const phone = apt.User?.PhoneNumber || "";
            const formattedTime = formatTime12h(apt.StartTime);
            const durationMins = apt.Duration || 30;

            let normalizedStatus = "scheduled";
            const rawStatus = (apt.Status || "").toLowerCase();
            if (rawStatus.includes("confirm")) normalizedStatus = "confirmed";
            else if (rawStatus.includes("progress")) normalizedStatus = "inProgress";
            else if (rawStatus.includes("complete")) normalizedStatus = "completed";
            else if (rawStatus.includes("pending")) normalizedStatus = "paymentPending";
            else if (rawStatus.includes("cancel")) normalizedStatus = "cancelled";

            let patientStatus = "Active";
            const typeLower = (apt.AppointmentType || "").toLowerCase();
            const reasonLower = (apt.Reason || "").toLowerCase();
            if (typeLower.includes("follow") || reasonLower.includes("follow") || apt.ParentAppointmentId) {
                patientStatus = "Follow-up";
            } else if (typeLower.includes("new") || reasonLower.includes("new")) {
                patientStatus = "New Patient";
            }

            let displayTime = formattedTime || apt.StartTime;
            if (apt.AppointmentDate) {
                const aptDateStr = new Date(apt.AppointmentDate).toISOString().split('T')[0];
                if (aptDateStr !== todayStr) {
                    const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
                    const d = new Date(apt.AppointmentDate);
                    const dateFormatted = `${d.getDate()} ${months[d.getMonth()]}`;
                    displayTime = `${dateFormatted} • ${formattedTime || apt.StartTime}`;
                }
            }

            return {
                id: String(apt.Id),
                // The same token number the web lists show; the list position only when the booking has none
                tokenNumber: apt.AppointmentNumber ? `Token #${apt.AppointmentNumber}` : `Token #${index + 1}`,
                time: displayTime,
                duration: `${durationMins} MIN`,
                patientName,
                doctorName,
                doctorId: apt.DoctorId || null,
                slotId: apt.SlotId || null,
                phoneNumber: phone,
                type: apt.IsTeleConsultation ? "videoCall" : "inClinic",
                category: apt.AppointmentType || apt.Reason || "Consultation",
                status: normalizedStatus,
                patientStatus,
                appointmentDate: apt.AppointmentDate,
                meetingUrl: apt.MeetingUrl || null,
                patientUserId: apt.UserId || null,
                relation: (apt.User?.Relation && apt.User?.Relation.toLowerCase() !== "self") ? apt.User.Relation : (apt.User?.IsPrimary ? "Self" : "Dependent"),
                isPrimary: apt.User?.IsPrimary ?? (apt.User?.Relation?.toLowerCase() === "self" || !apt.User?.ParentUserId),
                parentUserId: apt.User?.ParentUserId || null,
                orgId: apt.OrgId || null,
                hospitalId: apt.HospitalId || null,
                reason: apt.Reason || ""
            };
        });

        return {
            todayCount,
            confirmedCount,
            pendingCount,
            completedCount,
            aiOptimizationScore: 94,
            appointments: formattedList
        };
    }

    async bookAppointment(data: {
        doctorId: string;
        hospitalId: number;
        orgId: number;
        patientUserId?: string;
        parentUserId?: string;
        relation?: string;
        isPrimary?: boolean;
        patientName?: string;
        patientPhone: string;
        /** Country calling code of patientPhone, digits only; India (91) when not sent. */
        countryCode?: string;
        patientEmail?: string;
        email?: string;
        gender?: string;
        dob?: string;
        appointmentDate: string;
        startTime: string;
        reason?: string;
        appointmentType?: string;
        isTeleConsultation?: boolean;
        parentAppointmentId?: number | null;
        treatmentPlanIds?: string[];
        customTreatmentPlans?: { name: string; amount: number; description?: string }[];
        discountAmount?: number;
        includeConsultationFee?: boolean;
        consultationFee?: number;
        shareRecords?: boolean;
        grantRecordAccess?: boolean;
        /** How long the doctor may see the patient's records: 1_DAY, 7_DAYS (default) or 1_MONTH. */
        shareRecordsDuration?: string;
        /** The signed-in account that is booking. */
        requesterId?: string;
    }): Promise<any> {
        const userRepo = AppDataSource.getRepository(User);
        const userRoleRepo = AppDataSource.getRepository(UserRole);
        const patientRegRepo = AppDataSource.getRepository(PatientRegistration);
        const appointmentRepo = AppDataSource.getRepository(Appointment);
        const slotRepo = AppDataSource.getRepository(HealthcareProviderScheduleSlot);

        const phoneQuery = parsePhoneQuery(data.patientPhone, data.countryCode);
        if (!phoneQuery) {
            throw new Error("Valid patient phone number is required");
        }
        const cleanPhone = phoneQuery.national;

        // File the booking under the hospital's own organization. The app falls back to org 1 when a
        // hospital entry has no orgId, and the web lists (and this dashboard) filter by organization,
        // so such a booking never showed at that hospital.
        const bookedHospital = await AppDataSource.getRepository(Hospital).findOne({ where: { Id: data.hospitalId } });
        if (bookedHospital?.OrganizationId && Number(bookedHospital.OrganizationId) !== Number(data.orgId)) {
            data.orgId = Number(bookedHospital.OrganizationId);
        }

        // Only Active treatment plans can be attached to a new booking (checked before anything is saved)
        const { treatmentPlanService } = await import("../../../../services/Payments/treatment-plan.service.js");
        await treatmentPlanService.assertBookable(data.treatmentPlanIds);

        // 1. Verify Slot Availability & Ensure Time Slot Has Not Passed
        const now = new Date();
        const [appYear, appMonth, appDay] = (data.appointmentDate || "").split("-").map(Number);
        if (appYear && appMonth && appDay) {
            const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
            const appDate = new Date(appYear, appMonth - 1, appDay);
            if (appDate < today) {
                throw new Error("Appointment booking is not allowed for previous dates.");
            }
            const isToday = appYear === now.getFullYear() && (appMonth - 1) === now.getMonth() && appDay === now.getDate();
            if (isToday) {
                const timeParts = (data.startTime || "").split(":");
                if (timeParts.length >= 2) {
                    const slotHour = parseInt(timeParts[0], 10);
                    const slotMin = parseInt(timeParts[1], 10);
                    const currentMinutes = now.getHours() * 60 + now.getMinutes();
                    const slotMinutes = slotHour * 60 + slotMin;
                    if (slotMinutes <= currentMinutes) {
                        const reasonLower = (data.reason || "").toLowerCase();
                        if (reasonLower.includes("qr") || reasonLower.includes("scan") || reasonLower.includes("connect")) {
                            const curH = String(now.getHours()).padStart(2, "0");
                            const curM = String(now.getMinutes()).padStart(2, "0");
                            data.startTime = `${curH}:${curM}:00`;
                        } else {
                            throw new Error("Appointment booking is not allowed for past time slots.");
                        }
                    }
                }
            }
        }

        let doctorUserId = String(data.doctorId || "").trim();
        const isGuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(doctorUserId);

        let provider: any = null;
        const hpRepo = AppDataSource.getRepository(HealthcareProvider);
        if (isGuid) {
            provider = await healthcareProviderRepository.findByUserIdAndHospital(doctorUserId, data.hospitalId);
        } else {
            const providerIdNum = Number(doctorUserId);
            if (!isNaN(providerIdNum)) {
                provider = await hpRepo.findOne({ where: { Id: providerIdNum, IsDeleted: false } });
                if (provider && provider.UserId) {
                    doctorUserId = provider.UserId;
                    // A provider row is one doctor at one hospital: use their row at the booked hospital
                    if (Number(provider.HospitalId) !== Number(data.hospitalId)) {
                        provider = await healthcareProviderRepository.findByUserIdAndHospital(doctorUserId, data.hospitalId);
                    }
                }
            }
        }

        // The appointment is filed under this hospital, so the doctor must work there. Older app
        // builds could list another hospital's doctor, and this used to book them anyway (or,
        // with no doctor found, the hospital's first doctor).
        if (!provider) {
            throw new Error("This doctor doesn't see patients at the chosen hospital. Please choose the doctor again.");
        }

        const providerIdNum = provider ? provider.Id : (Number(data.doctorId) || 1);
        const normalizedStartTime = (data.startTime || "10:00:00").trim();
        const startPrefix = normalizedStartTime.slice(0, 5);

        const slot = await slotRepo.createQueryBuilder("slot")
            .where("slot.ProviderId = :providerId", { providerId: providerIdNum })
            .andWhere("slot.HospitalId = :hospitalId", { hospitalId: data.hospitalId })
            .andWhere("CAST(slot.SlotDate AS DATE) = CAST(:targetDate AS DATE)", { targetDate: data.appointmentDate })
            .andWhere("slot.StartTime LIKE :startTimePattern", { startTimePattern: `${startPrefix}%` })
            .andWhere("slot.IsDeleted = 0")
            .getOne();

        if (slot) {
            if (slot.IsBooked) {
                throw new Error("The selected slot is already booked. Please select an available slot.");
            }
            if (!slot.IsAvailable) {
                throw new Error("The selected slot is blocked/unavailable. Please choose an available slot.");
            }
        }

        const providedEmail = (data.patientEmail || data.email || "").trim();
        const reqName = (data.patientName || "").trim();
        const reqRelation = (data.relation || "").trim();
        const isExplicitRelation = reqRelation.length > 0 && reqRelation.toLowerCase() !== "self";

        // Fetch all existing users under this phone number (both primary and family relations)
        const [phoneWhere, phoneParams] = phoneMatchSql("u", phoneQuery);
        const phoneUsers = await userRepo.createQueryBuilder("u")
            .where("u.IsDeleted = 0")
            .andWhere(phoneWhere, phoneParams)
            .getMany();

        const phoneUserIds = phoneUsers.map(u => u.Id);
        let linkedDependents: User[] = [];
        if (phoneUserIds.length > 0) {
            linkedDependents = await userRepo.createQueryBuilder("u")
                .where("u.IsDeleted = 0")
                .andWhere("u.ParentUserId IN (:...phoneUserIds)", { phoneUserIds })
                .getMany();
        }

        const allUsersMap = new Map<string, User>();
        for (const u of [...phoneUsers, ...linkedDependents]) {
            allUsersMap.set(u.Id, u);
        }
        const allAssociatedUsers = Array.from(allUsersMap.values());

        // Ids from the app are only trusted when they are user ids (the app can hold a token number like "YRA0012")
        const looksLikeUserId = (id?: string): id is string =>
            Boolean(id && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id.trim()));

        // Find primary user if one already exists
        let primaryUser = allAssociatedUsers.find(u => u.IsPrimary === true) ||
                          allAssociatedUsers.find(u => !u.ParentUserId) ||
                          null;
        if (!primaryUser && looksLikeUserId(data.parentUserId)) {
            const parent = await userRepo.findOne({ where: { Id: data.parentUserId.trim(), IsDeleted: false } });
            // A parent id in the request makes family: only the booker's own family, or the account on that number.
            if (parent && (isOnNumber(parent, phoneQuery) || (!!data.requesterId && await isFamilyLinked(data.requesterId, parent.Id)))) {
                primaryUser = parent;
            }
        }

        let patientUser: User | null = null;

        // 1. The patient the app picked
        if (looksLikeUserId(data.patientUserId)) {
            const pickedId = data.patientUserId.trim();
            patientUser = allUsersMap.get(pickedId.toUpperCase()) || allUsersMap.get(pickedId) || await userRepo.findOne({
                where: { Id: pickedId, IsDeleted: false }
            });
            if (patientUser) {
                const booker = data.requesterId;
                const mayBook = !!booker && ((await isFamilyLinked(booker, patientUser.Id)) || (await familyLinkService.isStaffAccount([booker])));
                if (!mayBook) throw new Error("You can only book for yourself and your family.");
            }
            if (patientUser && isExplicitRelation && patientUser.Relation !== reqRelation) {
                patientUser.Relation = reqRelation;
                await userRepo.save(patientUser);
            }
        }

        // 2. Match by Name among associated accounts (case-insensitive)
        const reqFirst = (reqName.toLowerCase().split(/\s+/)[0] || "");
        // Family members whose first name is the requested one; more than one is resolved below, never guessed
        const firstNameMatches = !patientUser && reqFirst.length >= 2
            ? allAssociatedUsers.filter(u => (u.FirstName || '').trim().toLowerCase() === reqFirst)
            : [];
        if (!patientUser && reqName.length > 0) {
            const reqFull = reqName.toLowerCase().replace(/\s+/g, " ");
            const fullNameOf = (u: User) => `${u.FirstName || ''} ${u.LastName || ''}`.trim().toLowerCase().replace(/\s+/g, " ");

            // The exact full name first. A first name alone is used only when one family member has it:
            // "mani drac" and "mani neeli" under one phone must not be mixed up.
            const nameMatch = allAssociatedUsers.find(u => fullNameOf(u) === reqFull)
                || (firstNameMatches.length === 1 ? firstNameMatches[0] : undefined);

            if (nameMatch) {
                patientUser = nameMatch;
                if (isExplicitRelation && patientUser.Relation !== reqRelation) {
                    patientUser.Relation = reqRelation;
                    await userRepo.save(patientUser);
                }
            }
        }

        // 3. The relation settles which of several same-named family members is meant, or who is meant
        // when no name was given. It never picks someone with a different name (a second son is a new person).
        if (!patientUser && isExplicitRelation) {
            const candidates = firstNameMatches.length > 1 ? firstNameMatches : (reqName.length === 0 ? allAssociatedUsers : []);
            const relationMatches = candidates.filter(u =>
                (u.Relation || '').trim().toLowerCase() === reqRelation.toLowerCase()
            );
            if (relationMatches.length === 1) {
                patientUser = relationMatches[0];
            }
        }

        // Several family members share this first name and nothing above told them apart: making another
        // account would only add a duplicate, so the app has to say which patient it means
        if (!patientUser && firstNameMatches.length > 1) {
            throw new Error(`More than one family member under this phone number is named "${reqName}". Select the patient from the list and try again.`);
        }

        // 4. If booking is for a dependent / relation (or patient name differs from primary user name)
        const primaryFullName = primaryUser ? `${primaryUser.FirstName || ''} ${primaryUser.LastName || ''}`.trim().toLowerCase() : "";
        const isNameDifferentFromPrimary = reqName.length > 0 && primaryFullName.length > 0 && 
                                           !primaryFullName.includes(reqName.toLowerCase()) && 
                                           !reqName.toLowerCase().includes(primaryFullName);

        const isBookingForDependent = isExplicitRelation || 
                                     data.isPrimary === false || 
                                     !!data.parentUserId || 
                                     (primaryUser != null && isNameDifferentFromPrimary);

        if (!patientUser && isBookingForDependent) {
            // Establish primary user if not existing
            if (!primaryUser) {
                primaryUser = new User();
                primaryUser.Id = uuidv4().toUpperCase(); // SQL Server returns ids in upper case; match it so apps can compare them
                primaryUser.IsPrimary = true;
                primaryUser.Relation = "Self";
                primaryUser.FirstName = "Primary";
                primaryUser.LastName = "Account";
                primaryUser.PhoneNumber = cleanPhone;
                primaryUser.CountryCode = phoneQuery.code;
                primaryUser.Status = true;
                primaryUser.IsDeleted = false;
                await userRepo.save(primaryUser);
            }

            // Enforce max 6 dependents per primary account
            const existingDependents = allAssociatedUsers.filter(u => u.Id !== primaryUser!.Id && (!u.IsPrimary || !!u.ParentUserId));
            if (existingDependents.length >= 6) {
                throw new Error("Maximum limit of 6 family relations reached for this primary account.");
            }

            const nameParts = (reqName || "Family Member").split(/\s+/);
            const firstName = nameParts[0] ? nameParts[0].charAt(0).toUpperCase() + nameParts[0].slice(1) : "Family";
            const lastName = nameParts.slice(1).join(" ") || "";

            patientUser = new User();
            patientUser.Id = uuidv4().toUpperCase(); // SQL Server returns ids in upper case; match it so apps can compare them
            patientUser.ParentUserId = primaryUser.Id;
            patientUser.IsPrimary = false;
            patientUser.Relation = reqRelation.length > 0 ? reqRelation : "Dependent";
            patientUser.FirstName = firstName;
            patientUser.LastName = lastName;
            patientUser.PhoneNumber = cleanPhone;
            patientUser.CountryCode = phoneQuery.code;
            if (data.gender) patientUser.Gender = data.gender;
            if (data.dob) (patientUser as any).DateOfBirth = data.dob;
            patientUser.Email = providedEmail.length > 0 ? providedEmail : "";
            patientUser.Status = true;
            patientUser.IsDeleted = false;
            await userRepo.save(patientUser);
        }

        // 5. If still not resolved, lookup or create primary / self user
        if (!patientUser) {
            if (primaryUser) {
                patientUser = primaryUser;
            } else {
                patientUser = new User();
                patientUser.Id = uuidv4().toUpperCase(); // SQL Server returns ids in upper case; match it so apps can compare them
                patientUser.IsPrimary = true;
                patientUser.Relation = "Self";

                const nameParts = (reqName || "Patient").split(/\s+/);
                patientUser.FirstName = nameParts[0] ? nameParts[0].charAt(0).toUpperCase() + nameParts[0].slice(1) : "Patient";
                patientUser.LastName = nameParts.slice(1).join(" ") || "";
                patientUser.PhoneNumber = cleanPhone;
                patientUser.CountryCode = phoneQuery.code;
                if (data.gender) patientUser.Gender = data.gender;
                if (data.dob) (patientUser as any).DateOfBirth = data.dob;
                patientUser.Email = providedEmail.length > 0 ? providedEmail : "";
                patientUser.Status = true;
                patientUser.IsDeleted = false;
                await userRepo.save(patientUser);
            }
        }

        // Ensure UserRole mapping exists for Patient
        const existingRole = await userRoleRepo.findOne({
            where: { UserId: patientUser.Id, OrganizationId: data.orgId, HospitalId: data.hospitalId, IsDeleted: false }
        });

        if (!existingRole) {
            const roleRepo = AppDataSource.getRepository(Role);
            const patientRole = await roleRepo.findOne({ where: { RoleName: "Patient" } });

            const userRole = new UserRole();
            userRole.UserId = patientUser.Id;
            userRole.RoleId = patientRole ? patientRole.Id : "4FC67429-28AE-4106-93EF-436228282ED0";
            userRole.OrganizationId = data.orgId;
            userRole.HospitalId = data.hospitalId;
            userRole.Status = true;
            userRole.IsDeleted = false;
            await userRoleRepo.save(userRole);
        }

        // Ensure PatientRegistration mapping exists
        const existingReg = await patientRegRepo.findOne({
            where: { UserId: patientUser.Id, OrganizationId: data.orgId, HospitalId: data.hospitalId }
        });

        if (!existingReg) {
            const patientReg = new PatientRegistration();
            patientReg.UserId = patientUser.Id;
            patientReg.OrganizationId = data.orgId;
            patientReg.HospitalId = data.hospitalId;
            patientReg.Status = true;
            patientReg.IsDeleted = false;
            await patientRegRepo.save(patientReg);
        }

        const defaultDoctorFee = (provider?.ConsultationFee !== undefined && provider?.ConsultationFee !== null)
            ? Number(provider.ConsultationFee)
            : 0;
        const isFeeIncluded = data.includeConsultationFee !== false && data.appointmentType !== "Without Consultation";
        const consultationFee = isFeeIncluded
            ? (data.consultationFee !== undefined && data.consultationFee !== null ? Number(data.consultationFee) : defaultDoctorFee)
            : 0;
        const requiresOnlinePayment = Boolean(data.isTeleConsultation && consultationFee > 0);

        // Create & Save Appointment
        const appointment = new Appointment();
        appointment.UserId = patientUser.Id;
        appointment.DoctorId = doctorUserId;
        appointment.OrgId = data.orgId;
        appointment.HospitalId = data.hospitalId;
        appointment.AppointmentDate = new Date(data.appointmentDate);
        appointment.StartTime = normalizedStartTime;
        appointment.Duration = 30;
        appointment.Reason = data.reason || "General Checkup";
        appointment.AppointmentType = data.appointmentType || (data.isTeleConsultation ? "Video Consultation" : "In-Clinic");
        appointment.IsTeleConsultation = data.isTeleConsultation || false;
        // The web's name for this status (AppointmentStatus): its lists, filters and counts look for "PaymentPending"
        appointment.Status = requiresOnlinePayment ? AppointmentStatus.PaymentPending : "Confirmed";
        appointment.CreatedBy = "MobileApp";
        if (data.parentAppointmentId) {
            appointment.ParentAppointmentId = Number(data.parentAppointmentId);
        }
        if (slot) {
            appointment.SlotId = slot.Id;
        }
        // End time and the hospital's token number for the day, as a web booking gets them. Without the
        // number the web showed no token and numbered its next booking as if this one did not exist.
        if (slot?.EndTime) {
            appointment.EndTime = slot.EndTime;
        } else if (/^\d{1,2}:\d{2}(:\d{2})?$/.test(normalizedStartTime)) {
            const [startH, startM] = normalizedStartTime.split(":").map(Number);
            const endMinutes = (startH * 60 + startM + (appointment.Duration || 30)) % (24 * 60);
            appointment.EndTime = `${String(Math.floor(endMinutes / 60)).padStart(2, "0")}:${String(endMinutes % 60).padStart(2, "0")}:00`;
        }
        try {
            appointment.AppointmentNumber = await appointmentRepository.getNextAppointmentNumber(data.hospitalId, appointment.AppointmentDate);
        } catch (numberErr) {
            console.error("[MobileAppointmentService] Could not number the appointment:", numberErr);
        }

        // Generate Zoom Link for Teleconsultation
        if (appointment.IsTeleConsultation) {
            try {
                const zoomMeeting = await zoomService.createMeeting(
                    `Consultation: ${data.reason || 'General'}`,
                    appointment.AppointmentDate
                );
                appointment.MeetingUrl = zoomMeeting.join_url;
            } catch (zoomErr) {
                console.error("Zoom meeting creation error during mobile booking:", zoomErr);
            }
        }

        const savedAppointment = await appointmentRepo.save(appointment);

        // 1. Link Treatment Plans
        if (data.treatmentPlanIds && data.treatmentPlanIds.length > 0) {
            try {
                const { AppointmentTreatmentPlan } = await import("../../../../models/Payments/appointment-treatment-plan.model.js");
                const atpRepo = AppDataSource.getRepository(AppointmentTreatmentPlan);
                for (const planId of data.treatmentPlanIds) {
                    const link = atpRepo.create({
                        AppointmentTreatmentPlanId: uuidv4(),
                        AppointmentId: savedAppointment.Id,
                        TreatmentPlanId: planId,
                        CreatedAt: new Date()
                    });
                    await atpRepo.save(link);
                }
            } catch (tpErr) {
                console.error("Error linking treatment plans in mobile appointment:", tpErr);
            }
        }

        // 1.5. Create & Link Custom Treatment Plans
        if (data.customTreatmentPlans && data.customTreatmentPlans.length > 0) {
            try {
                const { TreatmentPlan } = await import("../../../../models/Payments/treatment-plan.model.js");
                const { AppointmentTreatmentPlan } = await import("../../../../models/Payments/appointment-treatment-plan.model.js");
                const tpRepo = AppDataSource.getRepository(TreatmentPlan);
                const atpRepo = AppDataSource.getRepository(AppointmentTreatmentPlan);
                for (const customPlan of data.customTreatmentPlans) {
                    if (!customPlan.name) continue;
                    const newPlan = tpRepo.create({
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
                    await tpRepo.save(newPlan);

                    const link = atpRepo.create({
                        AppointmentTreatmentPlanId: uuidv4(),
                        AppointmentId: savedAppointment.Id,
                        TreatmentPlanId: newPlan.TreatmentPlanId,
                        CreatedAt: new Date()
                    });
                    await atpRepo.save(link);
                }
            } catch (customTpErr) {
                console.error("Error saving custom treatment plans in mobile appointment:", customTpErr);
            }
        }

        // 2. Create/consolidate Appointment Bill (matching web API logic)
        try {
            const { appointmentBillRepository } = await import("../../../../repositories/Payments/appointment-bill.repository.js");
            const discountAmount = Number(data.discountAmount || 0);

            // If it's a follow-up, locate the root parent appointment and append to existing bill
            let rootParentId: number | null = null;
            if (savedAppointment.ParentAppointmentId) {
                const apptRepo = AppDataSource.getRepository(Appointment);
                let currentId = savedAppointment.ParentAppointmentId;
                const visitedAppts = new Set<number>();
                while (currentId) {
                    if (visitedAppts.has(currentId)) break;
                    visitedAppts.add(currentId);
                    const parentAppt = await apptRepo.findOne({ where: { Id: currentId } });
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
                    await appointmentBillRepository.appendChildItemsToBill(parentBill.AppointmentBillId, savedAppointment.Id, {
                        consultationFee,
                        treatmentPlanIds: data.treatmentPlanIds || [],
                        customTreatmentPlans: data.customTreatmentPlans || [],
                        discountAmount
                    });
                    billAppended = true;
                }
            }

            if (!billAppended) {
                await appointmentBillRepository.createBillForAppointment(savedAppointment.Id, {
                    patientId: patientUser.Id,
                    providerId: data.doctorId,
                    hospitalId: data.hospitalId,
                    consultationFee,
                    treatmentPlanIds: data.treatmentPlanIds || [],
                    customTreatmentPlans: data.customTreatmentPlans || [],
                    discountAmount
                });
            }
        } catch (billErr) {
            console.error("Error creating appointment bill in mobile booking:", billErr);
        }

        // Mark Slot as Booked in Database:
        // Only in-clinic visits or zero-fee appointments can schedule/book the slot immediately without upfront online payment.
        // For online consultations requiring payment, the slot must NOT be scheduled/booked until payment is confirmed!
        if (slot && !requiresOnlinePayment) {
            slot.IsBooked = true;
            slot.Status = "Booked";
            await slotRepo.save(slot);
        }

        // The patient can let the doctor see all their records (every hospital, their own
        // uploads) for a while: 7 days unless they chose 1 day or 1 month. Only the patient
        // or their family can give this; a doctor or front desk booking for them can't.
        const recordAccessDurations: Record<string, { minutes: number; label: string }> = {
            "1_DAY": { minutes: 1440, label: "1 day" },
            "7_DAYS": { minutes: 10080, label: "7 days" },
            "1_MONTH": { minutes: 43200, label: "1 month" },
        };
        const accessDuration = recordAccessDurations[String(data.shareRecordsDuration || "").toUpperCase()]
            ? String(data.shareRecordsDuration).toUpperCase()
            : "7_DAYS";
        const shouldGrantAccess = data.shareRecords === true && data.grantRecordAccess !== false;
        let recordAccess: { duration: string; label: string; expiresAt: Date } | null = null;
        let bookedByPatient = false;
        if (shouldGrantAccess && data.requesterId && patientUser?.Id) {
            const { isFamilyLinked } = await import("../../../../middlewares/request-identity.js");
            bookedByPatient = await isFamilyLinked(data.requesterId, patientUser.Id).catch(() => false);
        }
        if (shouldGrantAccess && bookedByPatient && patientUser?.Id && data.doctorId) {
            try {
                const consentRepo = AppDataSource.getRepository(PatientAccessConsent);
                let consent = await consentRepo.findOne({
                    where: { PatientId: patientUser.Id, DoctorId: data.doctorId },
                    order: { Id: "DESC" }
                });

                const { minutes, label } = recordAccessDurations[accessDuration];
                const now = new Date();
                const expires = new Date(now.getTime() + minutes * 60 * 1000);
                const notes = `Given by the patient while booking (${label})`;

                if (consent) {
                    consent.Status = "APPROVED";
                    consent.Duration = accessDuration;
                    consent.DurationMinutes = minutes;
                    consent.RequestedAt = now;
                    consent.ApprovedAt = now;
                    consent.ExpiresAt = expires;
                    consent.HospitalId = data.hospitalId;
                    consent.OrganizationId = data.orgId;
                    consent.Notes = notes;
                    consent.UpdatedAt = now;
                    await consentRepo.save(consent);
                } else {
                    consent = consentRepo.create({
                        PatientId: patientUser.Id,
                        DoctorId: data.doctorId,
                        HospitalId: data.hospitalId,
                        OrganizationId: data.orgId,
                        Duration: accessDuration,
                        DurationMinutes: minutes,
                        Status: "APPROVED",
                        RequestedAt: now,
                        ApprovedAt: now,
                        ExpiresAt: expires,
                        Notes: notes
                    });
                    await consentRepo.save(consent);
                }
                recordAccess = { duration: accessDuration, label, expiresAt: expires };
                console.log(`[MobileAppointmentService] Patient ${patientUser.Id} gave doctor ${data.doctorId} record access for ${label}`);
            } catch (consentErr) {
                console.error("[MobileAppointmentService] Failed to grant record access:", consentErr);
            }
        }

        if (!requiresOnlinePayment) {
            // For in-clinic visits or zero-fee teleconsultations, send notifications immediately
            await this.sendAppointmentConfirmationNotifications(savedAppointment.Id);
        } else {
            console.log(`[MobileAppointmentService] Appointment #${savedAppointment.Id} is a teleconsultation requiring payment (₹${consultationFee}). Notifications withheld until payment is confirmed.`);
        }

        return {
            appointmentId: savedAppointment.Id,
            patientUserId: patientUser.Id,
            patientName: `${patientUser.FirstName || ""} ${patientUser.LastName || ""}`.trim(),
            appointmentDate: savedAppointment.AppointmentDate,
            startTime: savedAppointment.StartTime,
            status: savedAppointment.Status,
            requiresOnlinePayment,
            // Set when the doctor was given access to the patient's records (the app checks it)
            recordAccess
        };
    }

    /**
     * Dispatches Push Notifications (to doctor, patient & parent account) and WhatsApp booking template.
     * Called immediately for in-clinic/free bookings, or after payment verification for paid teleconsultations.
     */
    async sendAppointmentConfirmationNotifications(appointmentId: number): Promise<void> {
        try {
            const appointmentRepo = AppDataSource.getRepository(Appointment);
            const userRepo = AppDataSource.getRepository(User);
            const appt = await appointmentRepo.findOne({
                where: { Id: appointmentId },
                relations: ["User", "Doctor", "Hospital"]
            });

            if (!appt) {
                console.warn(`[MobileAppointmentService] Appointment #${appointmentId} not found for sending confirmation notifications.`);
                return;
            }

            const patientUser = appt.User;
            if (!patientUser) {
                console.warn(`[MobileAppointmentService] Patient user missing on appointment #${appointmentId}.`);
                return;
            }

            let doctorName = appt.Doctor ? `${appt.Doctor.FirstName || ""} ${appt.Doctor.LastName || ""}`.trim() : "";
            if (!doctorName || doctorName === "Doctor") {
                try {
                    const doctorUser = await userRepo.findOne({ where: { Id: appt.DoctorId } });
                    if (doctorUser?.FirstName) {
                        doctorName = `${doctorUser.FirstName} ${doctorUser.LastName || ""}`.trim();
                    }
                } catch (_) {}
            }
            if (!doctorName) doctorName = "Doctor";

            const patientName = `${patientUser.FirstName || ""} ${patientUser.LastName || ""}`.trim() || "Patient";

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

            const timeDisplay = formatTime12h(appt.StartTime || "10:00:00");

            // 1. Trigger Push Notification to Doctor & Patient (and Parent account if dependent)
            try {
                await pushNotificationService.notifyAppointmentBooked({
                    appointmentId: appt.Id,
                    doctorId: appt.DoctorId,
                    patientId: patientUser.Id,
                    parentUserId: patientUser.ParentUserId || null,
                    doctorName,
                    patientName,
                    date: dateStr,
                    time: timeDisplay,
                    consultationType: appt.AppointmentType || (appt.IsTeleConsultation ? "Video Consultation" : "In-Clinic")
                });
                console.log(`[MobileAppointmentService] Push notification sent for confirmed appointment #${appt.Id}`);
            } catch (pushErr) {
                console.error("[MobileAppointmentService] Failed to send appointment push notification:", pushErr);
            }

            const hospitalRepo = AppDataSource.getRepository(Hospital);
            const hospital = appt.Hospital || (appt.HospitalId ? await hospitalRepo.findOne({ where: { Id: appt.HospitalId } }) : null);
            const hospitalName = hospital?.Name || "our clinic";

            // 2. Trigger WhatsApp Message to Patient
            if (patientUser.PhoneNumber) {
                try {
                    const normalizedPhone = toInternationalPhone(patientUser.PhoneNumber, patientUser.CountryCode);

                    // Clean doctor name so "Dr." is not duplicated.
                    // Meta WhatsApp templates (video_call_template, appointment_conformation) already include "Dr. {{2}}" in their template text.
                    let cleanDoctorName = (doctorName || "").replace(/^(?:dr\.?|doctor)\s+/gi, "").trim();
                    while (/^(?:dr\.?|doctor)\s+/i.test(cleanDoctorName)) {
                        cleanDoctorName = cleanDoctorName.replace(/^(?:dr\.?|doctor)\s+/i, "").trim();
                    }
                    if (!cleanDoctorName) cleanDoctorName = "Doctor";

                    const templateName = appt.IsTeleConsultation ? "video_call_template" : "appointment_conformation";

                    let redirectionUrlId = "";
                    if (appt.IsTeleConsultation) {
                        try {
                            const { meetingRedirectionService } = await import("../../../../services/Appointments/meeting-redirection.service.js");
                            const redirection = await meetingRedirectionService.getOrCreateRedirection({
                                AppointmentId: appt.Id,
                                PatientId: patientUser.Id,
                                DoctorId: appt.DoctorId,
                                HospitalId: appt.HospitalId,
                                OrganizationId: appt.OrgId,
                                MeetingUrl: appt.MeetingUrl || "",
                                AppointmentDate: appt.AppointmentDate,
                                StartTime: appt.StartTime
                            });
                            if (redirection && redirection.UrlId) {
                                redirectionUrlId = redirection.UrlId;
                            }
                        } catch (redirErr) {
                            console.error("[MobileAppointmentService] Error creating meeting redirection for WhatsApp:", redirErr);
                        }
                    }

                    const components: any[] = [
                        {
                            type: "header",
                            parameters: [{ type: "text", text: hospitalName }]
                        },
                        {
                            type: "body",
                            parameters: [
                                { type: "text", text: patientName },
                                { type: "text", text: cleanDoctorName },
                                { type: "text", text: hospitalName },
                                { type: "text", text: dateStr },
                                { type: "text", text: timeDisplay }
                            ]
                        }
                    ];

                    if (appt.IsTeleConsultation && redirectionUrlId) {
                        components.push({
                            type: "button",
                            sub_type: "url",
                            index: "0",
                            parameters: [
                                { type: "text", text: redirectionUrlId }
                            ]
                        });
                    }

                    try {
                        await whatsappService.sendTemplateMessage(normalizedPhone, templateName, "en", components);
                        console.log(`[MobileAppointmentService] WhatsApp template '${templateName}' sent to ${normalizedPhone} for ${patientName} with Dr. ${cleanDoctorName}`);
                    } catch (templateErr) {
                        console.warn(`[MobileAppointmentService] WhatsApp template message failed, sending fallback text:`, templateErr);
                        const joinCallInfo = appt.MeetingUrl ? `\nJoin Call: ${appt.MeetingUrl}` : "";
                        const fallbackMessage = `Hello ${patientName},\n\nYour ${appt.IsTeleConsultation ? 'online consultation ' : ''}appointment with Dr. ${cleanDoctorName} at ${hospitalName} is confirmed for ${dateStr} at ${timeDisplay}.${joinCallInfo}\n\nThank you for choosing ${hospitalName}!`;
                        await whatsappService.sendTextMessage(normalizedPhone, fallbackMessage);
                        console.log(`[MobileAppointmentService] WhatsApp text message sent to ${normalizedPhone}`);
                    }
                } catch (waErr) {
                    console.error("[MobileAppointmentService] WhatsApp messaging error:", waErr);
                }
            }

            // 3. Trigger WhatsApp Message to Doctor using template 'doctor_appointment_confirmation'
            try {
                let doctorUser: User | null = appt.Doctor || null;
                if ((!doctorUser || !doctorUser.PhoneNumber) && appt.DoctorId) {
                    doctorUser = await userRepo.findOne({ where: { Id: appt.DoctorId } });
                }

                if (doctorUser?.PhoneNumber) {
                    const normalizedDocPhone = toInternationalPhone(doctorUser.PhoneNumber, doctorUser.CountryCode);

                    let docDisplayName = `${doctorUser.FirstName || ""} ${doctorUser.LastName || ""}`.trim() || doctorName;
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
                                { type: "text", text: timeDisplay }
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
                        console.log(`[MobileAppointmentService] WhatsApp doctor confirmation sent to Dr. ${docDisplayName} (${normalizedDocPhone}) for appointment #${appt.Id}`);
                    } catch (tplErr) {
                        console.warn(`[MobileAppointmentService] WhatsApp template 'doctor_appointment_confirmation' failed for doctor ${normalizedDocPhone}, sending fallback text:`, tplErr);
                        const fallbackMessage = `Dear Dr. ${docDisplayName},\n\nYour appointment at ${hospitalName} has been confirmed.\n\nPatient: ${patientName}\nDate: ${dateStr}\nTime: ${timeDisplay}\n\nThank you.\nYira Clinx`;
                        await whatsappService.sendTextMessage(normalizedDocPhone, fallbackMessage);
                        console.log(`[MobileAppointmentService] WhatsApp text fallback sent to doctor ${normalizedDocPhone}`);
                    }
                } else {
                    console.warn(`[MobileAppointmentService] Doctor for appointment #${appt.Id} has no phone number, skipping doctor WhatsApp.`);
                }
            } catch (docWaErr) {
                console.error("[MobileAppointmentService] Error sending doctor WhatsApp notification:", docWaErr);
            }
        } catch (err) {
            console.error("[MobileAppointmentService] Error in sendAppointmentConfirmationNotifications:", err);
        }
    }

    async updateAppointmentStatus(options: { appointmentId?: string; patientId?: string; doctorId?: string; status: string; requesterId?: string } | string, statusArg?: string): Promise<any> {
        const appointmentRepo = AppDataSource.getRepository(Appointment);
        let appointmentId: string | undefined;
        let patientId: string | undefined;
        let doctorId: string | undefined;
        let requesterId: string | undefined;
        let status: string;

        if (typeof options === "string") {
            appointmentId = options;
            status = statusArg || "Confirmed";
        } else {
            appointmentId = options.appointmentId;
            patientId = options.patientId;
            doctorId = options.doctorId;
            requesterId = options.requesterId;
            status = options.status;
        }

        // Statuses an appointment does not leave again
        const isCancelledStatus = (s?: string | null) => ["cancelled", "canceled"].includes((s || "").trim().toLowerCase());
        const closedStatuses = ["cancelled", "canceled", "completed", "rejected", "noshow", "no show"];

        let appointment: Appointment | null = null;
        if (appointmentId && !isNaN(Number(appointmentId)) && Number(appointmentId) > 0) {
            appointment = await appointmentRepo.findOne({
                where: { Id: Number(appointmentId) },
                relations: ["User", "Doctor", "Hospital"]
            });
        }

        if (!appointment && patientId && !appointmentId) {
            // Older app builds send only the patient. Change their latest appointment that is still open:
            // never one already cancelled or completed (a second cancel used to hit the same cancelled
            // visit again and leave the real booking active).
            const query = appointmentRepo.createQueryBuilder("apt")
                .leftJoinAndSelect("apt.User", "user")
                .leftJoinAndSelect("apt.Doctor", "doctor")
                .leftJoinAndSelect("apt.Hospital", "hospital")
                .where("apt.UserId = :patientId", { patientId })
                .andWhere("LOWER(LTRIM(RTRIM(COALESCE(apt.Status, '')))) NOT IN (:...closedStatuses)", { closedStatuses });
            if (doctorId) {
                query.andWhere("apt.DoctorId = :doctorId", { doctorId });
            }
            appointment = await query
                .orderBy("apt.AppointmentDate", "DESC")
                .addOrderBy("apt.StartTime", "DESC")
                .getOne();
            if (!appointment) {
                throw new Error("This patient has no open appointment to update.");
            }
        }

        if (!appointment) {
            throw new Error("Appointment not found");
        }

        if (requesterId) {
            await this.assertCanChangeAppointment(appointment, requesterId);
        }

        // Save the web's status names (AppointmentStatus): the app sends "In Progress", which the web's
        // lists, filters and dashboards (all looking for "InProgress") did not recognise
        const compactStatus = status.trim().toLowerCase().replace(/[\s_-]+/g, "");
        const statusAliases: Record<string, string> = { pendingpayment: AppointmentStatus.PaymentPending, canceled: AppointmentStatus.Cancelled };
        const normalizedStatus = statusAliases[compactStatus]
            || Object.values(AppointmentStatus).find(s => s.toLowerCase() === compactStatus)
            || status.trim();
        const isCancelled = isCancelledStatus(normalizedStatus);
        const currentStatus = (appointment.Status || "").trim().toLowerCase();

        // The same status again (a second tap on Cancel): nothing changes and nobody is messaged again
        if (currentStatus.replace(/[\s_-]+/g, "") === normalizedStatus.toLowerCase() || (isCancelled && isCancelledStatus(currentStatus))) {
            return { appointmentId: String(appointment.Id), status: appointment.Status, unchanged: true };
        }
        if (isCancelledStatus(currentStatus)) {
            throw new Error("This appointment is cancelled and its slot was released. Book a new appointment instead.");
        }
        if (isCancelled && currentStatus.includes("complet")) {
            throw new Error("A completed appointment cannot be cancelled.");
        }

        appointment.Status = normalizedStatus;
        appointment.UpdatedAt = new Date();
        await appointmentRepo.save(appointment);

        // A cancelled visit's charges come off its bill (unless money was already taken)
        if (isCancelled) {
            const { appointmentService } = await import("../../../../services/Appointments/appointment.service.js");
            await appointmentService.closeCancelledAppointmentCharges(appointment.Id);
        }

        // If status is cancelled, free up the doctor's schedule slot
        if (isCancelled && appointment.SlotId) {
            try {
                const slotRepo = AppDataSource.getRepository(HealthcareProviderScheduleSlot);
                const slot = await slotRepo.findOne({ where: { Id: appointment.SlotId } });
                if (slot) {
                    slot.IsBooked = false;
                    slot.Status = "Available";
                    await slotRepo.save(slot);
                    console.log(`[MobileAppointmentService] Slot #${appointment.SlotId} released for cancelled appointment #${appointment.Id}`);
                }
            } catch (slotErr) {
                console.error("[MobileAppointmentService] Error releasing slot on cancellation:", slotErr);
            }
        }

        const patientName = appointment.User ? `${appointment.User.FirstName || ""} ${appointment.User.LastName || ""}`.trim() : "Patient";
        let doctorName = appointment.Doctor ? `${appointment.Doctor.FirstName || ""} ${appointment.Doctor.LastName || ""}`.trim() : "Doctor";
        if (doctorName && !doctorName.startsWith("Dr.") && !doctorName.startsWith("Dr ")) {
            doctorName = `Dr. ${doctorName}`;
        }
        const dateStr = new Date(appointment.AppointmentDate).toLocaleDateString("en-IN", {
            day: "2-digit", month: "short", year: "numeric"
        });

        // Trigger Push Notification for status update (both patient and parent account if dependent)
        try {
            // A patient cancelling their own visit already sees it in the app, so they get no push for it.
            let changedByPatient = false;
            if (requesterId && appointment.UserId) {
                const { isFamilyLinked } = await import("../../../../middlewares/request-identity.js");
                changedByPatient = await isFamilyLinked(requesterId, String(appointment.UserId)).catch(() => false);
            }
            await pushNotificationService.notifyAppointmentStatusChanged({
                changedByPatient,
                appointmentId: appointment.Id,
                doctorId: appointment.DoctorId,
                patientId: appointment.UserId,
                parentUserId: appointment.User?.ParentUserId || null,
                doctorName,
                patientName,
                date: dateStr,
                status: appointment.Status
            });
        } catch (e) {
            console.error("Failed to send status update push notification:", e);
        }

        // Trigger WhatsApp Cancellation template message to Patient if cancelled
        if (isCancelled) {
            try {
                const { appointmentService } = await import("../../../../services/Appointments/appointment.service.js");
                await appointmentService.sendAppointmentCancellationWhatsApp(appointment.Id);
                console.log(`[MobileAppointmentService] WhatsApp cancellation template sent for appointment #${appointment.Id}`);
            } catch (waErr) {
                console.error("[MobileAppointmentService] Failed to send WhatsApp cancellation template:", waErr);
            }
        }

        return { appointmentId: String(appointment.Id), status: appointment.Status };
    }

    /**
     * Who may change an appointment's status: its doctor; its patient or an account in the patient's
     * family; or staff of its hospital (a doctor profile there, or a role there other than Patient).
     */
    private async assertCanChangeAppointment(appointment: Appointment, requesterId: string): Promise<void> {
        const same = (a?: string | null, b?: string | null) => !!a && !!b && a.trim().toUpperCase() === b.trim().toUpperCase();
        if (same(appointment.DoctorId, requesterId)) return;
        if (appointment.UserId && await isFamilyLinked(requesterId, appointment.UserId)) return;

        if (appointment.HospitalId && await canManageHospital(requesterId, appointment.HospitalId)) return;

        throw new Error("You are not allowed to change this appointment.");
    }

    /**
     * Retrieves all matching patient accounts (both independent / primary and dependent family accounts)
     * associated with a mobile phone number or name search.
     */
    async findPatientAccountsByPhone(
        phone: string,
        orgId?: number,
        hospitalId?: number,
        search?: string,
        countryCode?: string,
        /** The doctor asking: except for their own family, visits shown are only those with them. */
        doctorId?: string
    ): Promise<any> {
        const userRepo = AppDataSource.getRepository(User);
        const apptRepo = AppDataSource.getRepository(Appointment);

        const phoneQuery = parsePhoneQuery(phone, countryCode);
        const cleanPhone = phoneQuery?.national ?? (phone || "").replace(/[^\d]/g, "");

        let usersQuery = userRepo.createQueryBuilder("u")
            .where("u.IsDeleted = 0");

        if (phoneQuery) {
            const [phoneWhere, phoneParams] = phoneMatchSql("u", phoneQuery);
            usersQuery.andWhere(phoneWhere, phoneParams);
        } else if (search && search.trim().length > 0) {
            const searchPattern = `%${search.trim().toLowerCase()}%`;
            usersQuery.andWhere(
                "(LOWER(u.FirstName) LIKE :searchPattern OR LOWER(u.LastName) LIKE :searchPattern OR LOWER(COALESCE(u.FirstName, '') + ' ' + COALESCE(u.LastName, '')) LIKE :searchPattern OR u.PhoneNumber LIKE :searchPattern)",
                { searchPattern }
            );
        } else {
            return {
                matchingAccounts: [],
                totalCount: 0,
                primaryAccount: null,
                dependentAccounts: []
            };
        }

        const directUsers = await usersQuery.getMany();

        // Also fetch any dependent users linked by ParentUserId
        const directUserIds = directUsers.map(u => u.Id);
        let dependentUsers: User[] = [];
        if (directUserIds.length > 0) {
            dependentUsers = await userRepo.createQueryBuilder("u")
                .where("u.IsDeleted = 0")
                .andWhere("u.ParentUserId IN (:...directUserIds)", { directUserIds })
                .getMany();
        }

        // Combine and deduplicate
        const allUsersMap = new Map<string, User>();
        for (const u of [...directUsers, ...dependentUsers]) {
            allUsersMap.set(u.Id, u);
        }
        const allUsers = Array.from(allUsersMap.values());

        const matchingAccounts = await Promise.all(allUsers.map(async (u) => {
            const isPrimary = u.IsPrimary === true || !u.ParentUserId;
            const relation = (u.Relation && u.Relation.toLowerCase() !== "self") ? u.Relation : (isPrimary ? "Self" : "Dependent");
            const accountType: "Independent" | "Dependent" = isPrimary ? "Independent" : "Dependent";
            const fullName = `${u.FirstName || ''} ${u.LastName || ''}`.trim() || (isPrimary ? "Primary Account" : "Family Member");

            const onlyWith = doctorId && !(await isFamilyLinked(doctorId, u.Id)) ? doctorId : undefined;
            const lastQuery = apptRepo.createQueryBuilder("apt")
                .where("apt.UserId = :userId", { userId: u.Id })
                .andWhere("apt.Status != 'Cancelled'");
            if (onlyWith) lastQuery.andWhere("apt.DoctorId = :onlyWith", { onlyWith });
            const lastAppt = await lastQuery.orderBy("apt.AppointmentDate", "DESC").getOne();

            const count = await apptRepo.count({
                where: onlyWith ? { UserId: u.Id, DoctorId: onlyWith } : { UserId: u.Id }
            });

            return {
                id: u.Id,
                userId: u.Id,
                name: fullName,
                firstName: u.FirstName || '',
                lastName: u.LastName || '',
                phone: u.PhoneNumber || cleanPhone,
                countryCode: String(u.CountryCode || phoneQuery?.code || "91").replace(/\D/g, "") || "91",
                gender: u.Gender || 'Male',
                dob: u.DateOfBirth ? new Date(u.DateOfBirth).toISOString().split('T')[0] : '',
                email: u.Email && !u.Email.endsWith('@yira.ai') ? u.Email : '',
                relation: relation,
                isPrimary: isPrimary,
                parentUserId: u.ParentUserId || null,
                accountType: accountType,
                pastAppointmentsCount: count,
                lastVisitDate: lastAppt ? new Date(lastAppt.AppointmentDate).toISOString().split('T')[0] : null
            };
        }));

        // Sort: Independent / Primary accounts first, then dependents
        matchingAccounts.sort((a, b) => {
            if (a.isPrimary && !b.isPrimary) return -1;
            if (!a.isPrimary && b.isPrimary) return 1;
            return a.name.localeCompare(b.name);
        });

        const primaryAccount = matchingAccounts.find(a => a.isPrimary) || null;
        const dependents = matchingAccounts.filter(a => !a.isPrimary);

        return {
            matchingAccounts,
            totalCount: matchingAccounts.length,
            primaryAccount,
            dependentAccounts: dependents
        };
    }

    /**
     * Creates or links a dependent family member under a primary phone account.
     * Enforces the maximum limit of 6 family relations per primary account.
     */
    async createOrLinkDependent(data: {
        primaryPhone: string;
        /** Country calling code of primaryPhone, digits only; India (91) when not sent. */
        countryCode?: string;
        parentUserId?: string;
        name: string;
        relation: string;
        gender?: string;
        dob?: string;
        email?: string;
        orgId?: number;
        hospitalId?: number;
    }): Promise<any> {
        const userRepo = AppDataSource.getRepository(User);
        const userRoleRepo = AppDataSource.getRepository(UserRole);
        const patientRegRepo = AppDataSource.getRepository(PatientRegistration);
        const roleRepo = AppDataSource.getRepository(Role);

        const phoneQuery = parsePhoneQuery(data.primaryPhone, data.countryCode);
        if (!phoneQuery) {
            throw new Error("Valid primary phone number is required to link a family member");
        }
        const cleanPhone = phoneQuery.national;
        const [phoneWhere, phoneParams] = phoneMatchSql("u", phoneQuery);

        const reqRelation = (data.relation || "Dependent").trim();
        if (reqRelation.toLowerCase() === "self") {
            throw new Error("Relation for a family member cannot be 'Self'");
        }

        // Find or establish the primary account
        let primaryUser: User | null = null;
        const isUuid = (id?: string): boolean => Boolean(id && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id.trim()));
        if (data.parentUserId && isUuid(data.parentUserId)) {
            const parent = await userRepo.findOne({
                where: { Id: data.parentUserId.trim(), IsDeleted: false }
            });
            // Only when that account is on the typed number: otherwise this number would join its family.
            if (parent && isOnNumber(parent, phoneQuery)) primaryUser = parent;
        }
        if (!primaryUser) {
            primaryUser = await userRepo.createQueryBuilder("u")
                .where("u.IsDeleted = 0")
                .andWhere(phoneWhere, phoneParams)
                .andWhere("u.IsPrimary = 1")
                .getOne();
        }
        if (!primaryUser) {
            primaryUser = await userRepo.createQueryBuilder("u")
                .where("u.IsDeleted = 0")
                .andWhere(phoneWhere, phoneParams)
                .getOne();
        }

        if (!primaryUser) {
            // Create primary account first
            primaryUser = new User();
            primaryUser.Id = uuidv4().toUpperCase(); // SQL Server returns ids in upper case; match it so apps can compare them
            primaryUser.IsPrimary = true;
            primaryUser.Relation = "Self";
            primaryUser.FirstName = "Primary";
            primaryUser.LastName = "Account";
            primaryUser.PhoneNumber = cleanPhone;
            primaryUser.CountryCode = phoneQuery.code;
            primaryUser.Status = true;
            primaryUser.IsDeleted = false;
            await userRepo.save(primaryUser);
        }

        // Check existing dependents count (Max 6 limit!)
        const primaryId = primaryUser.Id.toUpperCase();
        const existingDependents = (await userRepo.createQueryBuilder("u")
            .where("u.IsDeleted = 0")
            .andWhere("(u.ParentUserId = :primaryId OR (u.PhoneNumber = :phone AND u.IsPrimary = 0))", {
                primaryId: primaryUser.Id,
                phone: cleanPhone
            })
            .getMany()).filter(d => d.ParentUserId?.toUpperCase() === primaryId || isOnNumber(d, phoneQuery));

        if (existingDependents.length >= 6) {
            throw new Error("Maximum limit of 6 family relations reached for this primary account.");
        }

        const nameParts = (data.name || "Family Member").trim().split(" ");
        const firstName = nameParts[0] ? nameParts[0].charAt(0).toUpperCase() + nameParts[0].slice(1) : "Family";
        const lastName = nameParts.slice(1).join(" ") || "";

        // Check if matching dependent already exists. The same name under one parent is the same person
        // whatever relation is chosen this time: adding "Manikanta" as "Other" and then as "Brother" made
        // two accounts, so the patient showed twice in every patient list.
        const norm = (s?: string | null) => (s || "").trim().toLowerCase().replace(/\s+/g, " ");
        const reqFullName = norm(`${firstName} ${lastName}`);
        const sameFirstName = (d: User) => norm(d.FirstName) === norm(firstName);
        const existingMatch = existingDependents.find(d => norm(`${d.FirstName || ''} ${d.LastName || ''}`) === reqFullName)
            // "Manikanta" and "Manikanta K": one of them has no last name, so they are taken as one person
            || existingDependents.find(d => sameFirstName(d) && (!norm(d.LastName) || !norm(lastName)))
            || existingDependents.find(d => sameFirstName(d) && norm(d.Relation) === norm(reqRelation));

        let dependentUser: User;
        if (existingMatch) {
            dependentUser = existingMatch;
            if (data.relation) dependentUser.Relation = reqRelation;
            if (data.gender) dependentUser.Gender = data.gender;
            if (data.dob) (dependentUser as any).DateOfBirth = data.dob;
            await userRepo.save(dependentUser);
        } else {
            dependentUser = new User();
            dependentUser.Id = uuidv4().toUpperCase(); // SQL Server returns ids in upper case; match it so apps can compare them
            dependentUser.ParentUserId = primaryUser.Id;
            dependentUser.IsPrimary = false;
            dependentUser.Relation = reqRelation;
            dependentUser.FirstName = firstName;
            dependentUser.LastName = lastName;
            dependentUser.PhoneNumber = cleanPhone;
            dependentUser.CountryCode = phoneQuery.code;
            if (data.gender) dependentUser.Gender = data.gender;
            if (data.dob) (dependentUser as any).DateOfBirth = data.dob;
            const providedEmail = (data.email || "").trim();
            dependentUser.Email = providedEmail.length > 0 ? providedEmail : "";
            dependentUser.Status = true;
            dependentUser.IsDeleted = false;
            await userRepo.save(dependentUser);
        }

        // Assign UserRole (Patient) & PatientRegistration if orgId/hospitalId provided
        const orgId = data.orgId;
        const hospitalId = data.hospitalId;
        if (orgId && hospitalId) {
            const existingRole = await userRoleRepo.findOne({
                where: { UserId: dependentUser.Id, OrganizationId: orgId, HospitalId: hospitalId, IsDeleted: false }
            });
            if (!existingRole) {
                const patientRole = await roleRepo.findOne({ where: { RoleName: "Patient" } });
                const userRole = new UserRole();
                userRole.UserId = dependentUser.Id;
                userRole.RoleId = patientRole ? patientRole.Id : "4FC67429-28AE-4106-93EF-436228282ED0";
                userRole.OrganizationId = orgId;
                userRole.HospitalId = hospitalId;
                userRole.Status = true;
                userRole.IsDeleted = false;
                await userRoleRepo.save(userRole);
            }

            const existingReg = await patientRegRepo.findOne({
                where: { UserId: dependentUser.Id, OrganizationId: orgId, HospitalId: hospitalId }
            });
            if (!existingReg) {
                const patientReg = new PatientRegistration();
                patientReg.UserId = dependentUser.Id;
                patientReg.OrganizationId = orgId;
                patientReg.HospitalId = hospitalId;
                patientReg.Status = true;
                patientReg.IsDeleted = false;
                await patientRegRepo.save(patientReg);
            }
        }

        return {
            id: dependentUser.Id,
            userId: dependentUser.Id,
            name: `${dependentUser.FirstName || ''} ${dependentUser.LastName || ''}`.trim(),
            firstName: dependentUser.FirstName || '',
            lastName: dependentUser.LastName || '',
            phone: dependentUser.PhoneNumber,
            gender: dependentUser.Gender || 'Male',
            dob: dependentUser.DateOfBirth ? new Date(dependentUser.DateOfBirth).toISOString().split('T')[0] : '',
            relation: dependentUser.Relation || 'Dependent',
            isPrimary: false,
            parentUserId: primaryUser.Id,
            accountType: "Dependent",
            totalDependentsCount: existingDependents.length + (existingMatch ? 0 : 1),
            maxLimit: 6
        };
    }
}

export const mobileAppointmentService = new MobileAppointmentService();

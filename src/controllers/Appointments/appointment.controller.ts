import { Request, Response } from "express";
import { appointmentService } from "../../services/Appointments/appointment.service.js";
import { ApiResponse } from "../../utils/response.utils.js";
import { signedInCallerId } from "../../middlewares/signed-in-caller.js";
import { mobile10, verifyLookupToken } from "../../services/Public/public-data.js";

/** Whether any account (primary or family member) uses this mobile number. */
const mobileHasAccount = async (mobile: string): Promise<boolean> => {
    if (mobile.length !== 10) return false;
    const { AppDataSource } = await import("../../config/database.js");
    const rows = await AppDataSource.query(
        `SELECT TOP 1 1 AS found FROM Users WHERE IsDeleted = 0 AND RIGHT(REPLACE(PhoneNumber, ' ', ''), 10) = @0`,
        [mobile]
    );
    return Array.isArray(rows) && rows.length > 0;
};

export class AppointmentController {
    /**
     * The public booking page books signed out. A visitor books for a profile already on a mobile number
     * (or for a new family member under it) only after proving that number with an OTP: the patient
     * lookup token from /api/public/patient-lookup/verify. A number with no account books as new.
     */
    async bookFromPulse(req: Request, res: Response) {
        try {
            const body = { ...(req.body ?? {}) };
            const lookupToken = body.lookupToken;
            delete body.lookupToken;

            const callerId = await signedInCallerId(req);
            if (!callerId) {
                const mobile = mobile10(body.patientPhone);
                if (!verifyLookupToken(lookupToken, mobile)) {
                    const namesProfile = Boolean(body.userId || body.parentUserId || body.ParentUserId);
                    if (namesProfile || await mobileHasAccount(mobile)) {
                        return res.status(401).json(ApiResponse.error("This mobile number already has an account. Verify it with the OTP to book."));
                    }
                }
            }

            const result = await appointmentService.bookAppointmentFromPulse(body, { trustedCaller: Boolean(callerId) });
            return res.status(201).json(ApiResponse.success(result, "Patient verified/registered, assigned to hospital, and appointment booked successfully."));
        } catch (error: any) {
            return res.status(400).json(ApiResponse.error(error.message));
        }
    }

    async book(req: Request, res: Response) {
        try {
            const result = await appointmentService.bookAppointment(req.body);
            return res.status(201).json(ApiResponse.success(result, "Appointment booked successfully."));
        } catch (error: any) {
            return res.status(400).json(ApiResponse.error(error.message));
        }
    }

    async getAppointments(req: Request, res: Response) {
        try {
            const orgId = req.query.orgId ? parseInt(String(req.query.orgId)) : undefined;
            const hospitalId = req.query.hospitalId ? parseInt(String(req.query.hospitalId)) : undefined;
            const userId = req.query.userId ? String(req.query.userId) : undefined;
            const doctorId = req.query.doctorId ? String(req.query.doctorId) : undefined;
            const date = req.query.date ? String(req.query.date) : undefined;
            const status = req.query.status ? String(req.query.status) : undefined;
            const startDate = req.query.startDate ? String(req.query.startDate) : undefined;
            const endDate = req.query.endDate ? String(req.query.endDate) : undefined;
            const page = req.query.page ? parseInt(String(req.query.page)) : undefined;
            const pageSize = req.query.pageSize ? parseInt(String(req.query.pageSize)) : undefined;

            const { data, summary, total, page: currentPage, pageSize: currentPageSize } = await appointmentService.getAppointments({ orgId, hospitalId, userId, doctorId, date, status, startDate, endDate, page, pageSize });
            return res.json({
                status: true,
                message: "Success",
                summary,
                data,
                total,
                page: currentPage,
                pageSize: currentPageSize,
                totalPages: Math.ceil(total / currentPageSize)
            });
        } catch (error: any) {
            return res.status(400).json(ApiResponse.error(error.message));
        }
    }

    async getDoctorAppointments(req: Request, res: Response) {
        try {
            const doctorId = String(req.params.doctorId);
            const date = String(req.query.date);
            const orgId = req.query.orgId ? parseInt(String(req.query.orgId)) : undefined;
            const hospitalId = req.query.hospitalId ? parseInt(String(req.query.hospitalId)) : undefined;
            const result = await appointmentService.getDoctorAppointments(doctorId, date, orgId, hospitalId);
            return res.json(ApiResponse.success(result));
        } catch (error: any) {
            return res.status(400).json(ApiResponse.error(error.message));
        }
    }

    async getHospitalAppointments(req: Request, res: Response) {
        try {
            const hospitalId = parseInt(req.query.hospitalId as string);
            const date = String(req.query.date);
            if (!hospitalId || !req.query.date) {
                return res.status(400).json(ApiResponse.error("Hospital ID and Date are required."));
            }
            const result = await appointmentService.getHospitalAppointments(hospitalId, date);
            return res.json(ApiResponse.success(result));
        } catch (error: any) {
            return res.status(400).json(ApiResponse.error(error.message));
        }
    }

    async getPatientAppointments(req: Request, res: Response) {
        try {
            const userId = String(req.params.userId);
            const result = await appointmentService.getPatientAppointments(userId);
            return res.json(ApiResponse.success(result));
        } catch (error: any) {
            return res.status(400).json(ApiResponse.error(error.message));
        }
    }

    async getPatientHospitalSummary(req: Request, res: Response) {
        try {
            const userId = String(req.params.userId);
            const result = await appointmentService.getPatientHospitalSummary(userId);
            return res.json(ApiResponse.success(result));
        } catch (error: any) {
            return res.status(400).json(ApiResponse.error(error.message));
        }
    }

    async getPatientAppointmentsByHospital(req: Request, res: Response) {
        try {
            const userId = String(req.params.userId);
            const hospitalId = parseInt(req.params.hospitalId as string);
            if (isNaN(hospitalId)) {
                return res.status(400).json(ApiResponse.error("Invalid Hospital ID."));
            }
            const result = await appointmentService.getPatientAppointmentsByHospital(userId, hospitalId);
            return res.json(ApiResponse.success(result));
        } catch (error: any) {
            return res.status(400).json(ApiResponse.error(error.message));
        }
    }

    async updateStatus(req: Request, res: Response) {
        try {
            const id = String(req.params.id || req.body.appointmentId || req.body.id);
            const status = req.body.status ? String(req.body.status) : undefined;
            const notes = req.body.notes !== undefined ? String(req.body.notes ?? "") : undefined;
            await appointmentService.updateAppointmentStatus(parseInt(id), status, notes);
            return res.json(ApiResponse.success(null, "Appointment updated successfully."));
        } catch (error: any) {
            return res.status(400).json(ApiResponse.error(error.message));
        }
    }

    async reschedule(req: Request, res: Response) {
        try {
            const id = String(req.params.id);
            const result = await appointmentService.rescheduleAppointment(parseInt(id), req.body);
            return res.json(ApiResponse.success(result, "Appointment rescheduled successfully."));
        } catch (error: any) {
            return res.status(400).json(ApiResponse.error(error.message));
        }
    }

    async cancel(req: Request, res: Response) {
        try {
            const id = String(req.params.id);
            const { slotId } = req.body;
            await appointmentService.cancelAppointment(parseInt(id), slotId);
            return res.json(ApiResponse.success(null, "Appointment cancelled successfully."));
        } catch (error: any) {
            return res.status(400).json(ApiResponse.error(error.message));
        }
    }

    async sendCancellationWhatsApp(req: Request, res: Response) {
        try {
            const id = parseInt(String(req.params.id), 10);
            const result = await appointmentService.sendAppointmentCancellationWhatsApp(id);
            return res.json(ApiResponse.success(result, "Appointment cancellation WhatsApp message processed."));
        } catch (error: any) {
            return res.status(400).json(ApiResponse.error(error.message));
        }
    }

    async createInstantMeeting(req: Request, res: Response) {
        try {
            const topic = req.body.topic || "Instant Consultation";
            const result = await appointmentService.createInstantMeeting(topic);
            return res.json(ApiResponse.success(result, "Instant meeting created successfully."));
        } catch (error: any) {
            return res.status(400).json(ApiResponse.error(error.message));
        }
    }

    async sendReminder(req: Request, res: Response) {
        try {
            const id = parseInt(String(req.params.id), 10);
            const { timeRemaining, templateName } = req.body;
            const { appointmentReminderService } = await import("../../services/Appointments/appointment-reminder.service.js");
            
            const result = await appointmentReminderService.sendAppointmentReminder(
                id, 
                timeRemaining || "10 minutes", 
                templateName || "remainder_template"
            );

            if (!result.success) {
                return res.status(400).json(ApiResponse.error(result.error || "Failed to send reminder"));
            }

            return res.json(ApiResponse.success(result, "WhatsApp appointment reminder sent successfully."));
        } catch (error: any) {
            return res.status(400).json(ApiResponse.error(error.message));
        }
    }
}

export const appointmentController = new AppointmentController();

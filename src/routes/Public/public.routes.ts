import { Router } from "express";
import { publicController as c } from "../../controllers/Public/public.controller.js";

/**
 * /api/public: what the signed-out pages may read, display fields only. logging.middleware.ts lets
 * this prefix through without a login; every other hospital, provider, role, payment and patient
 * route needs one (WASA 8 Dec 2026, finding 1).
 */
const publicRouter = Router();

publicRouter.get("/roles", c.roles.bind(c));
publicRouter.get("/default-organization", c.defaultOrganization.bind(c));
publicRouter.get("/hospitals", c.hospitals.bind(c));
publicRouter.get("/hospitals/:hospitalId/booking-settings", c.bookingSettings.bind(c));
publicRouter.get("/hospitals/:hospitalId/payment-configuration", c.paymentConfiguration.bind(c));
publicRouter.get("/payment-links/:transactionId", c.paymentLink.bind(c));
publicRouter.get("/doctors", c.doctors.bind(c));
publicRouter.get("/doctors/:id/slots", c.slots.bind(c));
publicRouter.post("/patient-lookup/send-otp", c.sendLookupOtp.bind(c));
publicRouter.post("/patient-lookup/verify", c.verifyLookupOtp.bind(c));

export { publicRouter };

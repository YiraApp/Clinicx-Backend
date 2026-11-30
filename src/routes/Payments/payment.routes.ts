import { Router } from "express";
import { paymentController } from "../../controllers/Payments/payment.controller.js";
import { createRoleMiddleware, staffJwtMiddleware } from "../../middlewares/staff-jwt.middleware.js";

/** A hospital's Razorpay keys: the hospital settings page's roles only. */
const paymentSettingsRoles = createRoleMiddleware(["Yira System Admin", "Org Admin", "Hospital Admin", "Front Desk"]);

const paymentRouter = Router();

paymentRouter.post("/create-order", paymentController.createOrder.bind(paymentController));
paymentRouter.post("/verify", paymentController.verify.bind(paymentController));
paymentRouter.post("/webhook", paymentController.webhook.bind(paymentController));
paymentRouter.post("/collect-cash", paymentController.collectManualCash.bind(paymentController));
paymentRouter.post("/send-link", paymentController.sendPaymentLink.bind(paymentController));
paymentRouter.get("/lookup/:transactionId", paymentController.lookupTransaction.bind(paymentController));
paymentRouter.get("/billing", paymentController.getBillingList.bind(paymentController));
paymentRouter.get("/bills", paymentController.getBillsList.bind(paymentController));
paymentRouter.get("/detail/:paymentId", paymentController.getPaymentDetail.bind(paymentController));
// An appointment's payment: staff only (front desk and doctor appointment pages).
paymentRouter.get("/by-appointment/:appointmentId", staffJwtMiddleware, paymentController.getPaymentByAppointment.bind(paymentController));
paymentRouter.get("/hospital-configuration/:hospitalId", paymentController.getHospitalPaymentConfiguration.bind(paymentController));
// Reading stays public (the booking page needs the key id; the secret is never sent); saving needs staff with these roles.
paymentRouter.post("/hospital-configuration", staffJwtMiddleware, paymentSettingsRoles, paymentController.saveHospitalPaymentConfiguration.bind(paymentController));
paymentRouter.put("/update-bill/:billId", paymentController.updateBillDetails.bind(paymentController));
paymentRouter.post("/generate-invoice/:billId", paymentController.generateInvoice.bind(paymentController));
paymentRouter.post("/create-bill", paymentController.createManualBill.bind(paymentController));

export { paymentRouter };



import { Router } from "express";
import { otpController } from "../../controllers/Account/otp.controller.js";
import { userController } from "../../controllers/Account/user.controller.js";
import { authMiddleware } from "../../middlewares/auth.middleware.js";
import { staffJwtMiddleware } from "../../middlewares/staff-jwt.middleware.js";

const otpRouter = Router();

/**
 * OTP Routes
 * These are grouped under /Account in the main index.ts
 */

// We protect these routes because the user must be authenticated (even if not verified) to trigger verification
otpRouter.post("/sendOTP", authMiddleware, otpController.sendOTP.bind(otpController));
otpRouter.post("/resendOTP", authMiddleware, otpController.resendOTP.bind(otpController));
otpRouter.post("/verifyOTP", authMiddleware, otpController.verifyOTP.bind(otpController));

// Public check for account existence
// Says whether a phone number has an account, and its roles: staff only (onboarding pages).
otpRouter.get("/checkPrimary/:phoneNumber", staffJwtMiddleware, userController.getPrimaryAccount.bind(userController));
// The same lookup with the number in the body, out of URLs and logs (WASA 8 Dec 2026, finding 4).
otpRouter.post("/checkPrimary", staffJwtMiddleware, userController.getPrimaryAccount.bind(userController));

export { otpRouter };

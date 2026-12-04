import { Router } from "express";
import { dietController } from "../../controllers/Diet/diet.controller.js";
import { authMiddleware, optionalAuthMiddleware } from "../../middlewares/auth.middleware.js";
import { mobilePatientDietController } from "../../MobileApi/v1/controllers/patient-diet.controller.js";

const dietRouter = Router();

// Master Foods
dietRouter.get("/foods", dietController.searchFoods.bind(dietController));
dietRouter.get("/foods/categories", dietController.getCategories.bind(dietController));
dietRouter.get("/foods/recommendations", dietController.getSlotRecommendations.bind(dietController));
dietRouter.get("/foods/recipe", optionalAuthMiddleware, dietController.getFoodRecipe.bind(dietController));
dietRouter.post("/foods/ask-ai", authMiddleware, dietController.askAboutFood.bind(dietController));
dietRouter.post("/foods", authMiddleware, dietController.createCustomFood.bind(dietController));
dietRouter.put("/foods/:id", authMiddleware, dietController.updateCustomFood.bind(dietController));
dietRouter.delete("/foods/:id", authMiddleware, dietController.deleteCustomFood.bind(dietController));

// Templates
dietRouter.get("/templates", optionalAuthMiddleware, dietController.listTemplates.bind(dietController));
dietRouter.get("/templates/:id", optionalAuthMiddleware, dietController.getTemplateById.bind(dietController));
dietRouter.post("/templates", authMiddleware, dietController.createTemplate.bind(dietController));
dietRouter.put("/templates/:id", authMiddleware, dietController.updateTemplate.bind(dietController));
dietRouter.delete("/templates/:id", authMiddleware, dietController.deleteTemplate.bind(dietController));
dietRouter.post("/templates/:id/duplicate", authMiddleware, dietController.duplicateTemplate.bind(dietController));

// Food Images (Admin - populates images from Pexels API)
dietRouter.post("/foods/populate-images", authMiddleware, dietController.populateFoodImages.bind(dietController));

// Patient portal: the signed-in patient's own plan
dietRouter.get("/my/today", authMiddleware, mobilePatientDietController.getTodayMeals.bind(mobilePatientDietController));
dietRouter.get("/my/plans/:planId", authMiddleware, mobilePatientDietController.getPlanDetails.bind(mobilePatientDietController));
dietRouter.put("/my/plans/:planId", authMiddleware, mobilePatientDietController.updateMyPlan.bind(mobilePatientDietController));

// Patient Diet Plans
dietRouter.post("/plans", authMiddleware, dietController.assignPlan.bind(dietController));
// The PDF a plan would get, before it is prescribed (nothing is saved)
dietRouter.post("/plans/preview", authMiddleware, dietController.previewPlanPdf.bind(dietController));
dietRouter.get("/plans/patient/:patientId", authMiddleware, dietController.getPatientPlans.bind(dietController));
// The signed-in doctor's plans ending soon (follow-up reminders on the dashboard)
dietRouter.get("/follow-ups", authMiddleware, dietController.getFollowUps.bind(dietController));
// Height, weight and allergies as recorded, to prefill a new plan
dietRouter.get("/patients/:patientId/basics", authMiddleware, dietController.getPatientBasics.bind(dietController));
dietRouter.get("/plans/:id", authMiddleware, dietController.getPlanDetails.bind(dietController));
dietRouter.get("/plans/:id/tracking", authMiddleware, dietController.getPlanTracking.bind(dietController));
dietRouter.put("/plans/:id", authMiddleware, dietController.updatePlan.bind(dietController));
dietRouter.patch("/plans/:id/status", authMiddleware, dietController.updatePlanStatus.bind(dietController));
// A meal's time, on one day or every day; allowed whenever needed (not only in the hour after prescribing)
dietRouter.patch("/plans/:id/meal-times", authMiddleware, dietController.updateMealTimes.bind(dietController));
dietRouter.get("/plans/:id/pdf", authMiddleware, dietController.openPlanPdf.bind(dietController));
dietRouter.post("/plans/:id/pdf", authMiddleware, dietController.savePlanPdf.bind(dietController));

export { dietRouter };

import { Router } from "express";
import { patientPrescriptionController } from "../../controllers/Appointments/patient-prescription.controller.js";

import { mobilePrescriptionController } from "../../MobileApi/v1/controllers/provider/prescription.controller.js";

const router = Router();

router.post("/", patientPrescriptionController.addPrescription);
// The PDF a draft would get, before it is saved (nothing is stored)
router.post("/preview", (req, res) => patientPrescriptionController.previewPrescription(req, res));
router.get("/:id/pdf", (req, res) => mobilePrescriptionController.getPrescriptionPdf(req, res));
router.put("/:id", patientPrescriptionController.updatePrescription);
// The prescription's revision history (each edit that changed it, with the version it replaced)
router.get("/:id/revisions", (req, res) => patientPrescriptionController.getPrescriptionRevisions(req, res));
router.get("/appointment/:appointmentId", patientPrescriptionController.getPrescriptionsByAppointment);
router.get("/patient/:patientId", patientPrescriptionController.getPatientPrescriptions);
router.delete("/:id", patientPrescriptionController.deletePrescription);

export default router;

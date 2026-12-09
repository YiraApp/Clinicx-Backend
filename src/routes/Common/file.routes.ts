import { Router } from "express";
import { fileController } from "../../controllers/Common/file.controller.js";
import { imageUpload } from "../../middlewares/upload.middleware.js";

const router = Router();

// Route for uploading multiple files
// Supports up to 10 files at once
// Logos, banners and icons only: PNG, JPG, WEBP or GIF, checked by signature (WASA 8 Dec 2026, finding 6)
router.post("/upload", imageUpload.array("files", 10), (req, res) => fileController.uploadFiles(req, res));

export default router;

const express = require("express");
const router = express.Router();
const {
    getAllPlants,
    getByPlantId,
    insertAllPlants,
    listSavedPlants,
    syncPlantsNow,
} = require("../../controllers/Broiler/plantController");

// /api/broiler/plant
router.get("/getAll", getAllPlants);
router.get("/get/:plant_id", getByPlantId);
router.post("/insert", insertAllPlants);
router.get("/saved", listSavedPlants);
router.post("/sync", syncPlantsNow);

module.exports = router;

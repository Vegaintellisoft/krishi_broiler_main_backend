const axios = require("axios");
const { query } = require("../config/db");

// Keeps broiler.plant in step with the SAP plant list, so a plant newly
// introduced in SAP is added automatically. Many backend screens (users,
// Bill of Supply list, dashboards, fallback when SAP is down) read plant
// names from broiler.plant, so it must not go stale.

const SYNC_INTERVAL_MS = 6 * 60 * 60 * 1000; // every 6 hours

let inFlight = null;

const fetchSapPlants = async () => {
    const response = await axios.request({
        method: "get",
        maxBodyLength: Infinity,
        timeout: 30000,
        url: `${process.env.BROILER_SAP_BASE_URL}/mobile_app/shed_ready/get_plant?sap-client=500`,
        auth: {
            username: process.env.BROILER_SAP_USERNAME,
            password: process.env.BROILER_SAP_PASSWORD
        }
    });
    if (response.status !== 200 || !Array.isArray(response.data)) {
        throw new Error("SAP returned an unexpected plant response");
    }
    return response.data.map(({ Key, Text }) => ({ plant_id: Key, plant_name: Text }));
};

// plants: [{ plant_id, plant_name }]. Inserts new plants and refreshes names.
// Returns the plant_ids that were newly added.
const upsertPlants = async (plants) => {
    const added = [];
    for (const p of plants || []) {
        const plantId = parseInt(String(p?.plant_id ?? "").trim(), 10);
        const plantName = String(p?.plant_name ?? "").trim();
        if (!Number.isInteger(plantId) || !plantName) continue;

        const existing = await query(
            "SELECT plant_name FROM broiler.plant WHERE plant_id = $1 LIMIT 1",
            [plantId]
        );

        if (existing && existing.length > 0) {
            if (existing[0].plant_name !== plantName) {
                await query(
                    `UPDATE broiler.plant
                     SET plant_name = $2, sap_status = true, updated_at = NOW()
                     WHERE plant_id = $1`,
                    [plantId, plantName]
                );
            }
            continue;
        }

        // broiler.plant.id has no default, so allocate the next id here.
        const inserted = await query(
            `INSERT INTO broiler.plant (id, plant_id, plant_name, sap_status, created_at, updated_at)
             SELECT COALESCE(MAX(id), 0) + 1, $1, $2, true, NOW(), NOW() FROM broiler.plant
             ON CONFLICT (plant_id) DO NOTHING
             RETURNING plant_id`,
            [plantId, plantName]
        );
        if (inserted && inserted.length > 0) added.push(plantId);
    }
    if (added.length > 0) {
        console.log(`Broiler plant sync: added new plant(s) ${added.join(", ")}`);
    }
    return added;
};

// Runs one sync at a time. Pass already-fetched SAP plants to skip the SAP call.
const syncBroilerPlants = (plants) => {
    if (inFlight) return inFlight;
    inFlight = (async () => {
        try {
            const list = plants || await fetchSapPlants();
            return await upsertPlants(list);
        } catch (err) {
            console.warn("Broiler plant sync failed:", err.message);
            return [];
        } finally {
            inFlight = null;
        }
    })();
    return inFlight;
};

const startBroilerPlantSync = () => {
    syncBroilerPlants();
    setInterval(() => syncBroilerPlants(), SYNC_INTERVAL_MS);
};

module.exports = { syncBroilerPlants, startBroilerPlantSync, fetchSapPlants, upsertPlants };

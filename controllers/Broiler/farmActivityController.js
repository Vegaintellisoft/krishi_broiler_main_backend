function parseDateForDb(val) {
    if (!val) return null;
    const str = String(val).trim();
    if (!str) return null;
    // If format is DD/MM/YYYY or DD-MM-YYYY
    const ddmmyyyy = str.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})/);
    if (ddmmyyyy) {
        const day = ddmmyyyy[1].padStart(2, '0');
        const month = ddmmyyyy[2].padStart(2, '0');
        const year = ddmmyyyy[3];
        return `${year}-${month}-${day}`;
    }
    // If format is YYYY-MM-DD or ISO
    const yyyymmdd = str.match(/^(\d{4})[\/\-](\d{1,2})[\/\-](\d{1,2})/);
    if (yyyymmdd) {
        const year = yyyymmdd[1];
        const month = yyyymmdd[2].padStart(2, '0');
        const day = yyyymmdd[3].padStart(2, '0');
        return `${year}-${month}-${day}`;
    }
    const parsed = new Date(str);
    if (!isNaN(parsed.getTime())) {
        return parsed.toISOString().split('T')[0];
    }
    return null;
}

const fs = require('fs');
const path = require('path');

const saveBase64Photos = (rawPhotos, prefix = 'photo') => {
    if (!rawPhotos) return rawPhotos;
    let photos = rawPhotos;
    if (typeof photos === 'string') {
        try { photos = JSON.parse(photos); } catch (_) { return rawPhotos; }
    }
    if (!Array.isArray(photos)) {
        if (typeof photos === 'object' && photos !== null) photos = [photos];
        else return rawPhotos;
    }

    const uploadDir = path.join(process.cwd(), 'uploads', 'broiler');
    if (!fs.existsSync(uploadDir)) {
        fs.mkdirSync(uploadDir, { recursive: true });
    }

    const processed = photos.map(photo => {
        if (photo && typeof photo === 'object' && photo.base64) {
            try {
                const ext = (photo.type && photo.type.includes('png')) ? '.png' : '.jpg';
                const cleanFileName = photo.fileName ? photo.fileName.replace(/[^a-zA-Z0-9._-]/g, '_') : (prefix + '_' + Date.now() + '_' + Math.round(Math.random() * 1000000) + ext);
                const filePath = path.join(uploadDir, cleanFileName);
                const base64Data = photo.base64.replace(/^data:image\/\w+;base64,/, '');
                fs.writeFileSync(filePath, Buffer.from(base64Data, 'base64'));
                return {
                    ...photo,
                    fileName: cleanFileName,
                    url: '/uploads/broiler/' + cleanFileName,
                    path: '/uploads/broiler/' + cleanFileName,
                };
            } catch (err) {
                console.error('Error saving base64 photo to disk:', err.message);
                return photo;
            }
        }
        return photo;
    });

    return JSON.stringify(processed);
};

const qs = require('qs');
const { format, parse, isValid } = require('date-fns');

const { query } = require("../../config/db");

const broilerDataEntry = require("./sap/broilerDataEntry.json");
const { sapSubmit } = require("./sap/sapSubmitService");

const TABLE_NAME = "farm_activity";


const FARM_ACTIVITY_COLUMNS = [
    "date",
    "plant",
    "running_km",
    "total_farms",
    "vehicle_no",
    "start_km",
    "upload_start_km",

    "farmer",
    "in_time",
    "out_time",
    "batch",
    "age",
    "housed",
    "stock",
    "farms_maintenance",
    "litter_quality",
    "drinker_cleaning",
    "body_weight",

    "mortality",
    "upload_mortality",
    "upload_material",
    "reason",
    "treatment",
    "cum_mortality_count",
    "cum_mortality_percentage",

    "material",
    "quantity_bags",
    "stock_bags",
    "cum_feed",
    "total_feed",
    "end_km",
    "upload_end_km",

    // SAP DMC det level fields
    "dfi_act_grams",    // zzDfiag
    "feed_bag_given",   // zzFbdg
    "cum_feed_given",   // zzCumF
    "std_given",        // zzStdg
    "stock_cum_feed",   // zzScf
    "std_body_weight"   // zzSbwt
];

function normalizeTimeString(timeStr) {
    if (!timeStr) return null;
    return timeStr.replace(/\u202f|\u00a0/g, ' ').trim();
}

const parseTimeFlexible = (timeStr) => {
    const formats = [
        "h:mm a",     // 5:30 PM
        "hh:mm a",    // 05:30 PM
        "HH:mm",      // 17:30
        "HH:mm:ss"    // 17:30:00
    ];

    for (const fmt of formats) {
        const parsed = parse(timeStr, fmt, new Date());
        if (isValid(parsed)) {
            return parsed;
        }
    }

    return null;
};

// ✅ CREATE
exports.create = async (req, res) => {
    try {
        const { date, cum_feed, stock_bags, quantity_bags, total_feed, end_km, ...rest } = req.body;

        // Use robust date parsing that handles DD/MM/YYYY, YYYY-MM-DD, ISO, etc.
        const formattedDate = parseDateForDb(date) || parseDateForDb(new Date());

        const user_id = req.body.user_id || "unknown";

        const cleanIntVal = (v) => {
            if (v === '' || v === null || v === undefined) return 0;
            const num = Math.round(Number(String(v).replace(/[^\d.-]/g, '')));
            return isNaN(num) ? 0 : num;
        };

        const cleanNumVal = (v) => {
            if (v === '' || v === null || v === undefined) return 0;
            const num = Number(String(v).replace(/[^\d.-]/g, ''));
            return isNaN(num) ? 0 : num;
        };

        // Allowed columns in broiler.farm_activity table
        const ALLOWED_DB_COLUMNS = new Set([
            "date", "plant", "running_km", "total_farms", "vehicle_no", "start_km", "upload_start_km",
            "farmer", "in_time", "out_time", "batch", "age", "housed", "stock",
            "farm_maintenance", "litter_quality", "drinker_cleaning", "body_weight",
            "mortality", "upload_mortality", "upload_material", "reason", "reason_text",
            "treatment", "cum_mortality_count", "cum_mortality_percentage",
            "material", "quantity_bags", "stock_bags", "cum_feed", "total_feed",
            "end_km", "upload_end_km", "user_id", "sap_status", "materials"
        ]);

        const updatedData = {
            cum_feed: cleanNumVal(cum_feed),
            stock_bags: cleanNumVal(stock_bags),
            quantity_bags: cleanNumVal(quantity_bags),
            total_feed: cleanNumVal(total_feed),
            end_km: cleanNumVal(end_km),
        };

        // Copy and sanitize fields from rest
        for (const [key, val] of Object.entries(rest)) {
            const targetKey = key === 'farms_maintenance' ? 'farm_maintenance' : key;
            if (!ALLOWED_DB_COLUMNS.has(targetKey)) continue; // Drop extra non-db keys (like user_name, line_id, etc.)

            if (["age", "housed", "mortality", "cum_mortality_count", "total_farms"].includes(targetKey)) {
                updatedData[targetKey] = cleanIntVal(val);
            } else if (["running_km", "start_km", "stock", "body_weight", "cum_mortality_percentage"].includes(targetKey)) {
                updatedData[targetKey] = cleanNumVal(val);
            } else {
                updatedData[targetKey] = val;
            }
        }

        if (rest.in_time) {
            const cleanInTime = normalizeTimeString(rest.in_time);
            const parsedInTime = parseTimeFlexible(cleanInTime);
            if (parsedInTime) {
                updatedData.in_time = format(parsedInTime, 'HH:mm:ss');
            } else if (/^\d{1,2}:\d{2}(:\d{2})?$/.test(cleanInTime)) {
                updatedData.in_time = cleanInTime.length === 5 ? cleanInTime + ':00' : cleanInTime;
            }
        }

        if (rest.out_time) {
            const cleanOutTime = normalizeTimeString(rest.out_time);
            const parsedOutTime = parseTimeFlexible(cleanOutTime);
            if (parsedOutTime) {
                updatedData.out_time = format(parsedOutTime, 'HH:mm:ss');
            } else if (/^\d{1,2}:\d{2}(:\d{2})?$/.test(cleanOutTime)) {
                updatedData.out_time = cleanOutTime.length === 5 ? cleanOutTime + ':00' : cleanOutTime;
            }
        }

        updatedData.date = formattedDate;
        updatedData.sap_status = false;
        updatedData.user_id = user_id;

        // Process photos safely
        if (updatedData.upload_mortality) {
            const parsedMort = (() => { try { const p = JSON.parse(updatedData.upload_mortality); return Array.isArray(p) ? p : null; } catch(_){ return null; } })();
            if (parsedMort && parsedMort.length > 0) {
                updatedData.upload_mortality = saveBase64Photos(updatedData.upload_mortality, "mortality");
            } else {
                updatedData.upload_mortality = "[]";
            }
        }
        if (updatedData.upload_material) {
            const parsedMat = (() => { try { const p = JSON.parse(updatedData.upload_material); return Array.isArray(p) ? p : null; } catch(_){ return null; } })();
            if (parsedMat && parsedMat.length > 0) {
                updatedData.upload_material = saveBase64Photos(updatedData.upload_material, "material");
            } else {
                updatedData.upload_material = "[]";
            }
        }
        if (updatedData.upload_start_km) {
            const parsedStart = (() => { try { const p = JSON.parse(updatedData.upload_start_km); return Array.isArray(p) ? p : null; } catch(_){ return null; } })();
            if (parsedStart && parsedStart.length > 0) {
                updatedData.upload_start_km = saveBase64Photos(updatedData.upload_start_km, "start_km");
            } else {
                updatedData.upload_start_km = "[]";
            }
        }
        if (updatedData.upload_end_km) {
            const parsedEnd = (() => { try { const p = JSON.parse(updatedData.upload_end_km); return Array.isArray(p) ? p : null; } catch(_){ return null; } })();
            if (parsedEnd && parsedEnd.length > 0) {
                updatedData.upload_end_km = saveBase64Photos(updatedData.upload_end_km, "end_km");
            } else {
                updatedData.upload_end_km = "[]";
            }
        }
        if (updatedData.materials && typeof updatedData.materials !== 'string') {
            updatedData.materials = JSON.stringify(updatedData.materials);
        }

        const columns = Object.keys(updatedData);
        const values = Object.values(updatedData);

        const placeholders = columns.map((_, i) => `$${i + 1}`).join(", ");

        const insertQuery = `
            INSERT INTO broiler.${broilerDataEntry[TABLE_NAME].pgTable} (${columns.join(", ")})
            VALUES (${placeholders})
            ON CONFLICT (date, plant, farmer)
            DO NOTHING
            RETURNING *;
        `;

        const dbResult = await query(insertQuery, values);

        if (dbResult.length === 0) {
            return res.status(409).json({
                status: false,
                message: "Record already exists"
            });
        }

        return res.status(201).json({
            status: true,
            message: `Farm activity record saved as draft`,
            data: dbResult
        });
    } catch (error) {
        console.error("Error while creating farm activity:", error);
        res.status(500).json({
            status: false,
            message: "Error while creating farm activity",
            error: error.message,
        });
    }
};

exports.submit = async (req, res) => {
    try {
        const { date, plant, total_farms, user_id, end_km, upload_end_km, running_km } = req.body;

        // ── Format date ──
        const formattedDate = parseDateForDb(date) || parseDateForDb(new Date());

        const plantList = (plant && plant !== 'NaN' && plant !== 'all' && plant !== 'null' && plant !== 'undefined')
            ? String(plant).split(',').map(p => p.trim()).filter(Boolean)
            : [];

        // ── If end_km is supplied, update all draft records first ──
        if (end_km !== undefined && end_km !== null && end_km !== '') {
            let processedEndKmPhotos = upload_end_km;
            if (upload_end_km) {
                processedEndKmPhotos = saveBase64Photos(upload_end_km, "end_km");
            }
            let uploadEndKmStr = processedEndKmPhotos;
            if (uploadEndKmStr && typeof uploadEndKmStr !== 'string') {
                uploadEndKmStr = JSON.stringify(uploadEndKmStr);
            }

            let updateQueryText = `
                UPDATE broiler.` + broilerDataEntry[TABLE_NAME].pgTable + `
                SET end_km = $1, 
                    upload_end_km = CASE 
                        WHEN $2::jsonb IS NOT NULL AND jsonb_array_length($2::jsonb) > 0 THEN $2::jsonb 
                        ELSE upload_end_km 
                    END, 
                    running_km = $3
                WHERE date = $4 AND sap_status = false`;
            let updateParams = [Number(end_km), uploadEndKmStr || null, Number(running_km) || null, formattedDate];

            if (plantList.length === 1) {
                updateParams.push(plantList[0]);
                updateQueryText += " AND plant = $" + updateParams.length;
            } else if (plantList.length > 1) {
                updateParams.push(plantList);
                updateQueryText += " AND plant = ANY($" + updateParams.length + "::text[])";
            }

            if (user_id) {
                updateParams.push(String(user_id));
                updateQueryText += " AND LOWER(TRIM(user_id::text)) = LOWER(TRIM($" + updateParams.length + "::text))";
            }
            updateQueryText += ";";
            await query(updateQueryText, updateParams);
        }

        // ── Fetch draft records ──
        let fetchQuery = `
            SELECT * 
            FROM broiler.` + broilerDataEntry[TABLE_NAME].pgTable + `
            WHERE date = $1 
            AND sap_status = false`;
        const fetchParams = [formattedDate];

        if (plantList.length === 1) {
            fetchParams.push(plantList[0]);
            fetchQuery += " AND plant = $" + fetchParams.length;
        } else if (plantList.length > 1) {
            fetchParams.push(plantList);
            fetchQuery += " AND plant = ANY($" + fetchParams.length + "::text[])";
        }

        if (user_id) {
            fetchParams.push(String(user_id));
            fetchQuery += " AND LOWER(TRIM(user_id::text)) = LOWER(TRIM($" + fetchParams.length + "::text))";
        }
        fetchQuery += ";";

        let dbResult = await query(fetchQuery, fetchParams);

        if (dbResult.length === 0) {
            return res.status(404).json({
                status: false,
                message: "No draft records found to submit for " + formattedDate
            });
        }

        const rows = dbResult;

        // ── Send all rows to SAP ──
        const sapPromises = rows.map(row => {
            let formattedRow = { ...row };

            if (formattedRow.date) {
                const parsedDate = new Date(formattedRow.date);
                if (!isNaN(parsedDate)) {
                    formattedRow.date = format(parsedDate, 'dd/MM/yyyy');
                }
            }

            return sapSubmit(TABLE_NAME, formattedRow);
        });

        const results = await Promise.allSettled(sapPromises);

        // ── Separate success & failed ──
        const successIds = [];
        const failed = [];

        results.forEach((result, index) => {
            const val = result.status === 'fulfilled' ? result.value : null;
            if (val && (val.status === true || val.status === 'true')) {
                successIds.push(rows[index].id);
            } else {
                const errDetail = result.reason || val?.data || val?.message || 'SAP Submission Failed';
                let cleanErr = typeof errDetail === 'string' ? errDetail : (errDetail?.message || JSON.stringify(errDetail) || 'Error');
                failed.push({
                    id: rows[index].id,
                    farmer: rows[index].farmer,
                    error: cleanErr
                });
            }
        });

        console.log("success ids : ", successIds);
        console.log("failed ids  : ", failed);

        // ── Update successful records ──
        if (successIds.length > 0) {
            const updateQuery = `
                UPDATE broiler.` + broilerDataEntry[TABLE_NAME].pgTable + `
                SET sap_status = true
                WHERE id = ANY($1::int[]);
            `;
            await query(updateQuery, [successIds]);
        }

        // ── Final response ──
        const isOverallSuccess = successIds.length > 0 || (failed.length === 0 && rows.length > 0);
        return res.status(200).json({
            status: isOverallSuccess,
            message: successIds.length > 0 ? `Successfully submitted ${successIds.length} farm activity records to SAP` : "SAP submission failed",
            success_count: successIds.length,
            failed_count: failed.length,
            failed_records: failed
        });

    } catch (error) {
        console.error("Error while submitting farm activity:", error);
        res.status(500).json({
            status: false,
            message: error.message || "Error while submitting farm activity",
            error: error.message,
        });
    }
};

exports.getEntries = async (req, res) => {
    try {
        const { date, plant, user_id } = req.query;

        if (!date) {
            return res.status(400).json({ error: "date is required" });
        }

        let formattedDate = date;
        const parsed = parse(date, 'd/M/yyyy', new Date());
        if (!isNaN(parsed)) {
            formattedDate = format(parsed, 'yyyy-MM-dd');
        }

        let sql = `SELECT * FROM broiler.${broilerDataEntry[TABLE_NAME].pgTable} WHERE date = $1`;
        const params = [formattedDate];

        if (plant && plant !== 'NaN' && plant !== 'all' && plant !== 'null' && plant !== 'undefined') {
            const plantList = String(plant).split(',').map(p => p.trim()).filter(Boolean);
            if (plantList.length === 1) {
                params.push(plantList[0]);
                sql += ` AND plant = $${params.length}`;
            } else if (plantList.length > 1) {
                params.push(plantList);
                sql += ` AND plant = ANY($${params.length}::text[])`;
            }
        }

        if (user_id) {
            params.push(String(user_id));
            sql += " AND LOWER(TRIM(user_id::text)) = LOWER(TRIM($" + params.length + "::text))";
        }

        sql += ` ORDER BY created_at DESC;`;

        const result = await query(sql, params);

        // ── Enrich with Line Information, Supervisor Names, and Farmer Names ──
        let lineMaster = [];
        try {
            lineMaster = await query(`SELECT id, line_id, name, plant, farmer_ids, user_ids FROM broiler.farmer_line_master ORDER BY id DESC`);
        } catch (e) {
            console.warn("Could not query farmer_line_master:", e.message);
        }

        let userMap = {};
        try {
            const drivers = await query("SELECT username, fullname FROM public.driver");
            drivers.forEach(d => {
                if (d.username) userMap[String(d.username).trim().toLowerCase()] = d.fullname;
            });
            const admins = await query("SELECT username, first_name, last_name FROM public.admin");
            admins.forEach(a => {
                if (a.username) userMap[String(a.username).trim().toLowerCase()] = `${a.first_name || ''} ${a.last_name || ''}`.trim();
            });
        } catch (e) {
            console.warn("Could not query driver/admin names:", e.message);
        }

        let farmerMap = {};
        try {
            const farmers = await query("SELECT farmer_id, farmer_name FROM broiler.farmer");
            farmers.forEach(f => {
                if (f.farmer_id) farmerMap[String(f.farmer_id).trim().toLowerCase()] = f.farmer_name;
            });
        } catch (e) {}

        if (Object.keys(farmerMap).length === 0) {
            try {
                const farmers = await query("SELECT lifnr, name1 FROM public.farmers");
                farmers.forEach(f => {
                    if (f.lifnr) farmerMap[String(f.lifnr).trim().toLowerCase()] = f.name1;
                });
            } catch (e) {}
        }

        const parseArraySafe = (val) => {
            if (!val) return [];
            if (Array.isArray(val)) return val.map(String);
            if (typeof val === 'string') {
                try {
                    const p = JSON.parse(val);
                    if (Array.isArray(p)) return p.map(String);
                } catch (_) {
                    return val.split(',').map(s => s.trim()).filter(Boolean);
                }
            }
            return [];
        };

        const enriched = (result || []).map(row => {
            const farmerCode = String(row.farmer || '').trim().toLowerCase();
            const uId = String(row.user_id || '').trim().toLowerCase();
            const pId = String(row.plant || '').trim().toLowerCase();

            // 1. Match Line by farmer_ids AND plant (strict plant match)
            let matchedLine = lineMaster.find(l => {
                const lPlant = String(l.plant || '').trim().toLowerCase();
                const matchesPlant = !pId || !lPlant || lPlant === pId;
                const fids = parseArraySafe(l.farmer_ids).map(f => f.trim().toLowerCase());
                return matchesPlant && fids.includes(farmerCode);
            });

            // 2. Fallback: Match Line by user_ids & plant
            if (!matchedLine) {
                matchedLine = lineMaster.find(l => {
                    const uids = parseArraySafe(l.user_ids).map(u => u.trim().toLowerCase());
                    const lPlant = String(l.plant || '').trim().toLowerCase();
                    const matchesUser = uids.includes(uId);
                    const matchesPlant = !pId || !lPlant || lPlant === pId;
                    return matchesUser && matchesPlant;
                });
            }

            // 3. Fallback: Match Line by farmer_ids only (if plant was unassigned or line missing)
            if (!matchedLine) {
                matchedLine = lineMaster.find(l => {
                    const fids = parseArraySafe(l.farmer_ids).map(f => f.trim().toLowerCase());
                    return fids.includes(farmerCode);
                });
            }

            return {
                ...row,
                line_id: matchedLine ? matchedLine.line_id : (row.line_id || null),
                line_name: matchedLine ? matchedLine.name : (row.line_name || null),
                user_name: userMap[uId] || row.user_name || row.user_id,
                farmer_name: farmerMap[farmerCode] || row.farmer_name || row.farmer,
            };
        });

        res.status(200).json({ status: true, data: enriched });
    } catch (error) {
        console.error("Error while fetching farm activity:", error);
        res.status(500).json({
            status: false,
            message: "Error while fetching farm activity",
            error: error.message,
        });
    }
};


// ✅ GET ALL
exports.getAll = async (req, res) => {
    try {
        const sql = `
      SELECT * 
      FROM farm_activities 
      ORDER BY date DESC, created_at DESC
    `;
        const result = await query(sql);

        if (result.length === 0) {
            return res.status(200).json({
                status: true,
                message: "The farm activities list is empty",
                data: [],
            });
        }

        res.status(200).json({ status: true, data: result });
    } catch (error) {
        console.error("Error while fetching farm activities:", error);
        res.status(500).json({
            status: false,
            message: "Error while fetching farm activities",
            error: error.message,
        });
    }
};

// ✅ GET ONE
exports.getOne = async (req, res) => {
    try {
        const { id } = req.params;
        const sql = `SELECT * FROM farm_activities WHERE id = $1`;
        const result = await query(sql, [id]);

        if (result.length === 0) {
            return res.status(404).json({
                status: false,
                message: `Farm activity with ID ${id} not found`,
            });
        }

        res.status(200).json({ status: true, data: result[0] });
    } catch (error) {
        console.error("Error while fetching single farm activity:", error);
        res.status(500).json({
            status: false,
            message: "Error while fetching farm activity",
            error: error.message,
        });
    }
};

// ✅ UPDATE
exports.update = async (req, res) => {
    try {
        const { id } = req.params;
        const data = req.body;

        const sql = `
      UPDATE farm_activities SET
        "date" = COALESCE($1, "date"),
        "in_time" = COALESCE($2, "in_time"),
        "out_time" = COALESCE($3, "out_time"),
        "running_km" = COALESCE($4, "running_km"),
        "total_farms" = COALESCE($5, "total_farms"),
        "plant_id" = COALESCE($6, "plant_id"),
        "vehicle_number" = COALESCE($7, "vehicle_number"),
        "start_km" = COALESCE($8, "start_km"),
        "end_km" = COALESCE($9, "end_km"),
        "farm_location" = COALESCE($10, "farm_location"),
        "batch_no" = COALESCE($11, "batch_no"),
        "age" = COALESCE($12, "age"),
        "housed" = COALESCE($13, "housed"),
        "stock" = COALESCE($14, "stock"),
        "farms_maintenance" = COALESCE($15, "farms_maintenance"),
        "litter_quality" = COALESCE($16, "litter_quality"),
        "drinker_cleaning" = COALESCE($17, "drinker_cleaning"),
        "body_weight" = COALESCE($18, "body_weight"),
        "mortality" = COALESCE($19, "mortality"),
        "upload_mortality" = COALESCE($20, "upload_mortality"),
        "reason" = COALESCE($21, "reason"),
        "treatment" = COALESCE($22, "treatment"),
        "cum_mortality_count" = COALESCE($23, "cum_mortality_count"),
        "cum_mortality_percentage" = COALESCE($24, "cum_mortality_percentage"),
        "bags_quantity" = COALESCE($25, "bags_quantity"),
        "feed_master" = COALESCE($26, "feed_master"),
        "bags_stock" = COALESCE($27, "bags_stock"),
        "updated_at" = CURRENT_TIMESTAMP
      WHERE id = $28
      RETURNING *;
    `;

        const values = [
            data.date,
            data.in_time,
            data.out_time,
            data.running_km,
            data.total_farms,
            data.plant_id,
            data.vehicle_number,
            data.start_km,
            data.end_km,
            data.farm_location,
            data.batch_no,
            data.age,
            data.housed,
            data.stock,
            data.farms_maintenance,
            data.litter_quality,
            data.drinker_cleaning,
            data.body_weight,
            data.mortality,
            data.upload_mortality,
            data.reason,
            data.treatment,
            data.cum_mortality_count,
            data.cum_mortality_percentage,
            data.bags_quantity,
            data.feed_master,
            data.bags_stock,
            id
        ];

        const result = await query(sql, values);

        if (result.length === 0) {
            return res.status(404).json({ status: false, message: `Farm activity with ID ${id} not found for update` });
        }

        res.status(200).json({
            status: true,
            message: "Farm activity updated successfully",
            data: result[0]
        });

    } catch (error) {
        console.error("Error while updating farm activity:", error);
        res.status(500).json({
            status: false,
            message: "Error while updating farm activity",
            error: error.message
        });
    }
};


// ✅ DELETE
exports.remove = async (req, res) => {
    try {
        const { id } = req.params;
        const sql = `DELETE FROM farm_activities WHERE id = $1 RETURNING id`;
        const result = await query(sql, [id]);

        if (result.length === 0) {
            return res.status(404).json({
                status: false,
                message: `Farm activity with ID ${id} not found for deletion`,
            });
        }

        res.status(200).json({
            status: true,
            message: `Farm activity with ID ${id} deleted successfully`,
        });
    } catch (error) {
        console.error("Error while deleting farm activity:", error);
        res.status(500).json({
            status: false,
            message: "Error while deleting farm activity",
            error: error.message,
        });
    }
};

// ✅ LIST (admin Farm Activity → Activity Log)
// Real mobile farm visits from broiler.farm_activity, one row per farmer visit.
// Query: from, to (YYYY-MM-DD, default yesterday → today), plant (optional).
exports.getList = async (req, res) => {
    try {
        const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
        const today = new Date();
        const yesterday = new Date(today);
        yesterday.setDate(today.getDate() - 1);

        const isYmd = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || ''));
        const from = isYmd(req.query.from) ? req.query.from : ymd(yesterday);
        const to = isYmd(req.query.to) ? req.query.to : ymd(today);
        const plant = String(req.query.plant || '').trim();

        const params = [from, to];
        let plantSql = '';
        if (plant) {
            params.push(plant);
            plantSql = ` AND fa.plant::text = $3::text`;
        }

        const rows = await query(`
            SELECT
                fa.id, TO_CHAR(fa.date, 'YYYY-MM-DD') AS date, fa.plant, p.plant_name,
                fa.user_id, fa.vehicle_no, fa.start_km, fa.end_km, fa.running_km, fa.total_farms,
                fa.farmer, fa.in_time, fa.out_time, fa.batch, fa.age, fa.housed, fa.stock,
                fa.farm_maintenance, fa.litter_quality, fa.drinker_cleaning, fa.body_weight,
                fa.mortality, fa.reason, fa.reason_text, fa.treatment,
                fa.cum_mortality_count, fa.cum_mortality_percentage,
                fa.material, fa.quantity_bags, fa.stock_bags, fa.cum_feed, fa.total_feed, fa.materials,
                fa.sap_status, fa.created_at
            FROM broiler.farm_activity fa
            LEFT JOIN broiler.plant p ON p.plant_id::text = fa.plant::text
            WHERE fa.date BETWEEN $1::date AND $2::date${plantSql}
            ORDER BY fa.date DESC, fa.created_at DESC
        `, params) || [];

        // Display names for users (drivers / admins) and farmers
        const userMap = {};
        const drivers = await query("SELECT username, fullname FROM public.driver") || [];
        drivers.forEach(d => { if (d.username) userMap[String(d.username).trim().toLowerCase()] = d.fullname; });
        const admins = await query("SELECT username, first_name, last_name FROM public.admin") || [];
        admins.forEach(a => {
            if (a.username) userMap[String(a.username).trim().toLowerCase()] = `${a.first_name || ''} ${a.last_name || ''}`.trim();
        });

        const farmerMap = {};
        const addFarmer = (code, name) => {
            if (!code || !name) return;
            const key = String(code).trim().toLowerCase();
            if (key && !farmerMap[key]) farmerMap[key] = name;
        };
        const farmers = await query(`SELECT farmer_supplier, farmer_no, farmer_name FROM broiler.farmer`) || [];
        farmers.forEach(f => { addFarmer(f.farmer_supplier, f.farmer_name); addFarmer(f.farmer_no, f.farmer_name); });

        const data = rows.map(r => {
            let materials = r.materials;
            if (typeof materials === 'string') { try { materials = JSON.parse(materials); } catch (_) { materials = []; } }
            const materialLabel = Array.isArray(materials) && materials.length
                ? materials.map(m => m.material_label || m.material).filter(Boolean).join(', ')
                : (r.material || '');
            const farmerKey = String(r.farmer || '').trim().toLowerCase();
            return {
                ...r,
                materials: undefined,
                user_name: userMap[String(r.user_id || '').trim().toLowerCase()] || r.user_id || '',
                farmer_name: farmerMap[farmerKey] || '',
                material_label: materialLabel,
            };
        });

        return res.status(200).json({ status: true, from, to, data });
    } catch (error) {
        console.error("Error while listing broiler farm activities:", error);
        return res.status(500).json({ status: false, message: "Error while fetching farm activities", error: error.message });
    }
};
